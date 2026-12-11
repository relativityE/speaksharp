"use strict";
const {isDeepStrictEqual}=require('node:util');
const REPO='relativityE/speaksharp';
const PATH='.github/workflows/nightly-node.yml';
const REF='refs/heads/main';
const WORKFLOW=REPO+'/'+PATH+'@'+REF;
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
        let seen=null;
        for(const suffix of ['/attempts/1','']){
            const response=await fetchImpl('https://api.github.com/repos/'+REPO+'/actions/runs/'+runId+suffix,
                {headers:{Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(10_000)});
            if(!response.ok)return false;
            const r=await response.json();
            if(String(r?.id)!==runId||r.run_attempt!==1||r.repository?.full_name!==REPO||
                r.head_repository?.full_name!==REPO||r.path!==PATH||r.event!=='schedule'||r.head_branch!=='main'||
                !/^[a-f0-9]{40}$/.test(r.head_sha??'')||r.status!=='completed'||!TERMINAL.has(r.conclusion))return false;
            const pair={sha:r.head_sha,conclusion:r.conclusion};
            if(seen&&!isDeepStrictEqual(seen,pair))return false;
            seen=pair;
        }
        return true;
    }catch{return false;}
}
module.exports={isNightlyRecoveryBinding,nightlyAttemptIsTerminal};
