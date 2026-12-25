"use strict";
/**
 * The finalized report of one finished nightly: the run's own report, plus a person's signed answers for J1.a, J1.b and J3.a.
 *
 *   GH_TOKEN=<read token> node finalized-nightly-report-cli.cjs --run <run id> --zips <folder> --signed <folder> --out <new folder>
 *
 * --zips    the run's artifacts as GitHub serves them, one `<artifact name>.zip` each. Every one is checked against the SHA-256 that GitHub's API
 *           records for the run now (verified-run-artifacts.cjs). With no token, no record or any difference, it refuses.
 * --signed  the person's copies: `nightly-human-review-<J1|J3.a>-<run id>-1/` with the signed worksheet and the finalizer's result.
 * --out     a new folder. The run's own report is history: it is read, its digest is recorded, and it is never written.
 *
 * The verified artifacts must first give the run's own result again with no answers; then the answers are applied, and nothing but the legs they
 * settle may differ. The finalizer is run again here, and only its fresh result counts (signed-human-review.cjs).
 * Exit 0: the finalized verdict is PASS. 1: it is anything else. 78: refused, and nothing is written.
 */
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {renderHostedNightlySummary}=require('./hosted-nightly-report.cjs');
const {exactFile,reportFromHostedArtifacts}=require('./hosted-nightly-report-cli.cjs');
const {readSignedReview,runFinalizer,signedReviewLines}=require('./signed-human-review.cjs');
const {verifiedRunArtifacts}=require('./verified-run-artifacts.cjs');

const SCHEMA='nightly-finalized-report/v1';
const RUN=/^[1-9]\d{0,15}$/;
/** What a report says of its legs and rows, without its reasons (GitHub's own job results are not among the artifacts). */
const judged=report=>({binding:report?.binding,plan:report?.selection?.planDigest,verdict:report?.selection?.verdict,
    invalid:(report?.selection?.invalid??[]).map(x=>x.leg),
    legs:Object.fromEntries(Object.entries(report?.selection?.parents??{}).map(([id,x])=>[id,x.status])),
    rows:Object.fromEntries(Object.entries(report?.selection?.subtests??{}).map(([id,x])=>[id,x.status]))});
const githubReader=async()=>(await import('../../../scripts/production-release-policy.mjs')).readGithub;

/** `{refused, name?}` with a fixed word (and the artifact it is about), or `{finalized}`. */
async function finalizedNightlyReport({zips,signed,runId,readGithub,finalize=runFinalizer,makeReport=reportFromHostedArtifacts}={}){
    if(!path.isAbsolute(zips??'')||!path.isAbsolute(signed??'')||!RUN.test(runId??''))return {refused:'input-unusable'};
    const verified=await verifiedRunArtifacts({zips,runId,readGithub});
    if(verified.refused)return verified;
    const {root,headSha,artifacts}=verified;
    try{
        const bytes=await exactFile(root,`nightly-journey-report-${runId}-1`,'nightly-journey-report.json',4*1024*1024);
        let original;
        try{original=JSON.parse(bytes.toString('utf8'));}catch{return {refused:'original-report-missing'};}
        const binding=original?.binding,planDigest=original?.selection?.planDigest;
        if(binding?.runId!==runId||binding.attempt!==1||binding.orchestrationSha!==headSha||typeof planDigest!=='string')return {refused:'original-report-not-this-run'};
        const unsigned=await makeReport({root,binding,planDigest});
        if(!unsigned||!isDeepStrictEqual(judged(unsigned),judged(original)))return {refused:'artifacts-do-not-give-the-original-result'};
        const signatures={};
        let finalizerRan=true;
        const report=await makeReport({root,binding,planDigest,signedAnswer:async(dispatch,disposition)=>{
            let answer=null;
            try{answer=await readSignedReview({root,signed,dispatch,binding,disposition,finalize});}catch{finalizerRan=false;}
            if(answer)signatures[dispatch]={state:answer.state,legs:answer.legs,...(answer.digests?{sha256:answer.digests}:{})};
            return answer;
        }});
        if(!finalizerRan)return {refused:'finalizer-could-not-run'};
        const settled=new Set(Object.values(signatures).flatMap(x=>Object.keys(x.legs)));
        const before=judged(original),after=judged(report);
        if(!isDeepStrictEqual(after.rows,before.rows)||!isDeepStrictEqual(after.invalid,before.invalid)||
            Object.keys({...before.legs,...after.legs}).some(id=>after.legs[id]!==before.legs[id]&&!settled.has(id)))return {refused:'more-than-the-signed-legs-changed'};
        return {finalized:{schema:SCHEMA,binding,original:{sha256:createHash('sha256').update(bytes).digest('hex'),verdict:before.verdict},artifacts,signatures,report}};
    }finally{await fs.rm(root,{recursive:true,force:true});}
}
function renderFinalizedSummary({binding,original,artifacts,signatures,report}){
    return [`# Finalized report of nightly run ${binding.runId}`,'',
        `The run's own report is unchanged. Its verdict was ${original.verdict} (SHA-256 ${original.sha256}). This one adds only the signed answers below.`,
        `All ${artifacts.length} artifacts read here match the SHA-256 that GitHub records for the run.`,
        ...signedReviewLines(signatures),'',renderHostedNightlySummary(report)].join('\n');
}
async function main(argv,{readGithub,finalize}={}){
    const arg=name=>{const i=argv.indexOf(`--${name}`);return i>=0?argv[i+1]:undefined;};
    const refuse=reason=>{process.stderr.write(`finalized report refused: ${reason}\n`);return 78;};
    if(!arg('run')||!arg('zips')||!arg('signed')||!arg('out'))return refuse('usage: --run <run id> --zips <folder> --signed <folder> --out <new folder>');
    let zips,signed,out;
    try{
        [zips,signed]=await Promise.all([arg('zips'),arg('signed')].map(x=>fs.realpath(x)));
        out=path.join(await fs.realpath(path.dirname(path.resolve(arg('out')))),path.basename(path.resolve(arg('out'))));
    }catch{return refuse('a folder cannot be read');}
    if([zips,signed].some(x=>out===x||out.startsWith(x+path.sep)))return refuse('the new folder is inside a folder that is read');
    if(!readGithub&&!process.env.GH_TOKEN)return refuse('GH_TOKEN is missing, so GitHub\'s record of the run cannot be read');
    const {refused,name,finalized}=await finalizedNightlyReport({zips,signed,runId:arg('run'),readGithub:readGithub??await githubReader(),finalize});
    if(refused)return refuse(name?`${refused}: ${name}`:refused);
    try{await fs.mkdir(out);}catch{return refuse('the new folder exists already or cannot be made');}
    await fs.writeFile(path.join(out,'nightly-finalized-report.json'),JSON.stringify(finalized,null,2)+'\n',{flag:'wx'});
    const summary=renderFinalizedSummary(finalized);
    await fs.writeFile(path.join(out,'nightly-finalized-report.md'),summary+'\n',{flag:'wx'});
    process.stdout.write(summary+'\n');
    return finalized.report.selection.verdict==='PASS'?0:1;
}
if(require.main===module)main(process.argv.slice(2)).then(code=>{process.exitCode=code;},()=>{process.stderr.write('finalized report refused: unreadable\n');process.exitCode=78;});
module.exports={finalizedNightlyReport,main,renderFinalizedSummary};
