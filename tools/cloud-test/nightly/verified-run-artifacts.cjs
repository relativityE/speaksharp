"use strict";
/**
 * One finished nightly's artifacts, taken only from downloads that GitHub's own record of the run vouches for.
 *
 * GitHub records a SHA-256 for every artifact when it is uploaded. This reads the run and its artifact list from GitHub's API now, refuses unless
 * the run is the exact one asked for, and refuses unless every artifact that the report reads is present as a zip with the recorded digest.
 * Only then is it unpacked, into a new private folder. A folder that someone has already unpacked is never used.
 */
const {execFile}=require('node:child_process');
const {createHash}=require('node:crypto');
const {constants}=require('node:fs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

const REPO='relativityE/speaksharp';
const WORKFLOW='.github/workflows/nightly-node.yml';
const SHA=/^[a-f0-9]{40}$/,DIGEST=/^sha256:([a-f0-9]{64})$/,NAME=/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const MAX_ZIP=64*1024*1024,PAGE=100;
/** The artifacts the run's report job downloads (nightly-node.yml), and no others. */
const reportReads=(name,runId)=>name.startsWith('nightly-')||(name.startsWith('billing-local-stack-')&&name.endsWith('-'+runId))||name==='account-deletion-local-stack-'+runId;

/** GitHub's record: `{headSha,artifacts:[{name,sha256}]}`, or `{refused}`. Throws when GitHub cannot be read. */
async function runRecord({runId,readGithub}){
    const run=await readGithub(`/repos/${REPO}/actions/runs/${runId}`);
    if(run?.id!==Number(runId)||run.run_attempt!==1||!SHA.test(run.head_sha??'')||run.status!=='completed'||run.head_branch!=='main'||
        ![WORKFLOW,WORKFLOW+'@refs/heads/main'].includes(run.path)||run.repository?.full_name!==REPO||run.head_repository?.full_name!==REPO)return {refused:'github-has-another-run'};
    const listed=[];
    for(let page=1,total=1;listed.length<total;page+=1){
        const got=await readGithub(`/repos/${REPO}/actions/runs/${runId}/artifacts?per_page=${PAGE}&page=${page}`);
        if(!Array.isArray(got?.artifacts)||!got.artifacts.length||!Number.isSafeInteger(got.total_count)||got.total_count>500)return {refused:'github-artifact-record-unusable'};
        total=got.total_count;listed.push(...got.artifacts);
    }
    const read=listed.filter(a=>typeof a?.name==='string'&&reportReads(a.name,runId));
    if(!read.length||new Set(read.map(a=>a.name)).size!==read.length||read.some(a=>!NAME.test(a.name)||!DIGEST.test(a.digest??'')||
        a.workflow_run?.id!==Number(runId)||a.workflow_run.head_sha!==run.head_sha))return {refused:'github-artifact-record-unusable'};
    return {headSha:run.head_sha,artifacts:read.map(a=>({name:a.name,sha256:DIGEST.exec(a.digest)[1]}))};
}
const unzip=(file,to)=>new Promise((resolve,reject)=>{
    execFile('unzip',['-qq','-n',file,'-d',to],{timeout:60_000,env:{PATH:process.env.PATH??''}},err=>err?reject(err):resolve());
});
/** `{root, headSha, artifacts}` for the caller to read and then remove, or `{refused, name?}`. `zips` holds one `<artifact name>.zip` for each artifact. */
async function verifiedRunArtifacts({zips,runId,readGithub}){
    let record;
    try{record=await runRecord({runId,readGithub});}catch{return {refused:'github-record-unavailable'};}
    if(record.refused)return record;
    const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nightly-verified-'));
    const refuse=async(refused,name)=>{await fs.rm(root,{recursive:true,force:true});return {refused,name};};
    for(const {name,sha256} of record.artifacts){
        let bytes;
        try{
            const file=await fs.open(path.join(zips,name+'.zip'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
            try{const st=await file.stat();bytes=st.isFile()&&st.size<=MAX_ZIP?await file.readFile():null;}finally{await file.close();}
        }catch{bytes=null;}
        if(!bytes)return refuse('artifact-zip-missing',name);
        if(createHash('sha256').update(bytes).digest('hex')!==sha256)return refuse('artifact-differs-from-github-record',name);
        // The checked bytes themselves are unpacked, not the file they came from.
        await fs.writeFile(path.join(root,name+'.zip'),bytes,{flag:'wx',mode:0o600});
    }
    // Every download is checked before any is unpacked.
    const unread=(await Promise.all(record.artifacts.map(async({name})=>{
        const copy=path.join(root,name+'.zip');
        try{await unzip(copy,path.join(root,name));await fs.rm(copy);return null;}catch{return name;}
    }))).find(Boolean);
    if(unread)return refuse('artifact-zip-unreadable',unread);
    return {root,...record};
}
module.exports={verifiedRunArtifacts};
