"use strict";
const {isDeepStrictEqual}=require('node:util');
const REPO='relativityE/speaksharp';
const PATH='.github/workflows/nightly-node.yml';
const REF='refs/heads/main';
const WORKFLOW=REPO+'/'+PATH+'@'+REF;
const {verifyManualChildClaim}=require('./manual-child-claim.cjs');
const SHA=/^[a-f0-9]{40}$/;
const TERMINAL=new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);

/**
 * Read-only ownership proof for prospective nightly recovery. The caller must
 * still validate the original server-written ownership tag and the distinct
 * recovery authorization. This function cannot list or delete any account.
 */
function isNightlyRecoveryBinding(binding){
    const runId=binding?.runId;
    return typeof runId==='string'&&/^[1-9]\d{0,15}$/.test(runId)&&
        isDeepStrictEqual(binding,{repository:REPO,workflow:WORKFLOW,runId,runAttempt:'1',role:'rwt-journey'});
}
async function nightlyAttemptIsTerminal(binding,fetchImpl=globalThis.fetch){
    if(!isNightlyRecoveryBinding(binding))return false;
    const runId=binding.runId;
    try {
        const read=async path=>{
            const response=await fetchImpl('https://api.github.com'+path,
                {headers:{Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(10_000)});
            return response.ok?response.json():null;
        };
        let seen=null;
        let manualRun=null;
        for(const suffix of ['/attempts/1','']){
            const r=await read('/repos/'+REPO+'/actions/runs/'+runId+suffix);
            if(String(r?.id)!==runId||r.run_attempt!==1||r.repository?.full_name!==REPO||
                r.head_repository?.full_name!==REPO||r.path!==PATH||!['schedule','workflow_dispatch'].includes(r.event)||r.head_branch!=='main'||
                !/^[a-f0-9]{40}$/.test(r.head_sha??'')||r.status!=='completed'||!TERMINAL.has(r.conclusion))return false;
            const pair={sha:r.head_sha,conclusion:r.conclusion,event:r.event};
            if(r.event==='workflow_dispatch'){
                if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(r.created_at??'')||
                    !Number.isSafeInteger(r.actor?.id)||r.triggering_actor?.id!==r.actor.id)return false;
                pair.arrived=r.created_at;
                pair.actor=r.actor.id;
                manualRun=r;
            }
            if(seen&&!isDeepStrictEqual(seen,pair))return false;
            seen=pair;
        }
        if(!manualRun)return true;
        const base='/repos/'+REPO;
        const head=await read(base+'/git/ref/heads/nightly-regression-state');
        if(head?.ref!=='refs/heads/nightly-regression-state'||head.object?.type!=='commit'||!SHA.test(head.object.sha??''))
            return false;
        const date=manualRun.created_at.slice(0,10);
        // This run's own run-keyed claim; a manual run claimed before that change is read under its date key.
        for(const preChangeDateKey of [false,true]){
            const path=base+'/contents/occurrence/'+(preChangeDateKey?date:date+'-run-'+runId)+'.json?ref='+head.object.sha;
            const file=await read(path);
            if(file?.type!=='file')continue;
            if(file.encoding!=='base64'||!Number.isSafeInteger(file.size)||file.size<1||file.size>8192||
                typeof file.content!=='string'||file.content.length>16384)return false;
            const bytes=Buffer.from(file.content,'base64');
            if(bytes.length!==file.size)return false;
            const claim=JSON.parse(bytes.toString('utf8'));
            return verifyManualChildClaim({runId,slot:date+'T03:00:00Z',sourceSha:manualRun.head_sha,
                servedSha:claim?.servedSha,stateCommit:head.object.sha,preChangeDateKey,
                read:async p=>p===path?file:p===base+'/git/ref/heads/nightly-regression-state'?head:null});
        }
        return false;
    }catch{return false;}
}
module.exports={isNightlyRecoveryBinding,nightlyAttemptIsTerminal};
