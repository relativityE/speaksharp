"use strict";
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {buildHostedNightlyReport}=require('./hosted-nightly-report.cjs');
const {collectHostedBrowserDispositions}=require('./collect-hosted-browser-dispositions.cjs');
const {ordinaryBrowserCommand}=require('./ordinary-browser-command.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const SHA=/^[a-f0-9]{40}$/;

async function exactFile(root,artifact,file){
    const target=path.join(root,artifact);
    try{
        if(!(await fs.lstat(target)).isDirectory())return null;
        const f=await fs.open(path.join(target,file),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
            const st=await f.stat();
            if(!st.isFile()||st.nlink!==1||st.size<1||st.size>8192)return null;
            const bytes=await f.readFile();
            return bytes.length===st.size?bytes:null;
        }finally{await f.close();}
    }catch{return null;}
}

async function reportFromHostedArtifacts({root,binding}={}){
    if(!path.isAbsolute(root??'')||typeof binding?.runId!=='string'||!/^[1-9]\d{0,15}$/.test(binding.runId)||
        binding.attempt!==1||!SHA.test(binding.servedSha??'')||!SHA.test(binding.orchestrationSha??''))return null;
    const suffix=binding.runId+'-1';
    const artifacts=new Map();
    for(const {id} of DISPATCHES.filter(d=>ordinaryBrowserCommand(d.id))){
        const name='nightly-disposition-'+id+'-'+suffix;
        const bytes=await exactFile(root,name,'nightly-disposition.json');
        if(bytes)artifacts.set(name,bytes);
    }
    const ordinary=collectHostedBrowserDispositions({...binding,artifacts});
    const rows=(ordinary?.rows??[]).filter(x=>x.executed).map(x=>({binding,id:x.id,scope:'deployed-product',
        executed:true,outcome:x.outcome,cleanupVerified:x.cleanup==='verified',reason:x.reason}));
    for(const dispatch of ['J1','J3.a','J3.b','J8']){
        const bytes=await exactFile(root,'nightly-coaching-'+dispatch+'-'+suffix,dispatch==='J8'?
            'nightly-j8-disposition.json':'nightly-coaching-disposition.json');
        if(!bytes)continue;
        let report;
        try{report=JSON.parse(bytes.toString('utf8'));}catch{continue;}
        const owned=Object.values(DISPATCHES.find(d=>d.id===dispatch).suites).flat();
        if(!isDeepStrictEqual(report?.binding,binding)||report?.executed!==true||report.admitted!==true||
            report.qualification!=='nightly-only'||!Array.isArray(report.executedLegs)||
            new Set(report.executedLegs).size!==report.executedLegs.length||
            report.executedLegs.some(id=>!owned.includes(id)))continue;
        for(const id of report.executedLegs){
            const outcome=report.legs?.[id];
            if(!['PASS','FAIL','HOLD'].includes(outcome))continue;
            rows.push({binding,id,scope:'deployed-product',executed:true,outcome,
                cleanupVerified:report.stop===false,reason:report.stop===false?'named-browser-check-observed':'cleanup-unproven'});
        }
    }
    let trialBrowser=null;
    const trial=await exactFile(root,'nightly-trial-J1e-'+suffix,'nightly-trial-browser-disposition.json');
    if(trial){
        try{
            const report=JSON.parse(trial.toString('utf8'));
            if(isDeepStrictEqual(report?.binding,binding)&&report.admitted===true&&
                ['PASS','FAIL','HOLD'].includes(report.rows?.crossing)&&
                ['PASS','FAIL','HOLD'].includes(report.rows?.freshSignIn)){
                trialBrowser={crossing:report.rows.crossing,freshSignIn:report.rows.freshSignIn,
                    cleanupVerified:report.cleanupVerified===true,notCounted:'server-refusal-probes-not-proven'};
            }
        }catch{/* Invalid or absent trial evidence stays not run. */}
    }
    return {...buildHostedNightlyReport({binding,receipts:rows}),supplemental:{trialBrowser}};
}
if(require.main===module){
    const root=process.env.NIGHTLY_DISPOSITIONS_DIRECTORY;
    const binding={runId:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT==='1'?1:null,
        orchestrationSha:process.env.GITHUB_SHA,servedSha:process.env.NIGHTLY_SERVED_SHA};
    reportFromHostedArtifacts({root,binding}).then(r=>{
        process.stdout.write(JSON.stringify(r??{reason:'nightly-report-binding-unavailable'})+'\n');
        process.exitCode=r?0:78;
    });
}
module.exports={reportFromHostedArtifacts};
