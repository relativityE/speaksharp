"use strict";
/**
 * A person's signed answers for J1 and J3.a, read after the run by the separate finalized report (finalized-nightly-report-cli.cjs).
 *
 * The run keeps the files a person reads and signs (human-review-evidence.cjs) and publishes their digest in its own disposition. The person
 * fills in the worksheet and `pnpm rwt:finalize` writes `<suite>.final.json`. Nothing in that file is trusted: the same finalizer is run again
 * here, on this run's own kept receipt and readback and the signed worksheet, and only its fresh result is scored, by the nightly's own scorer
 * (regression-run.cjs). A signed copy that says anything else is refused. The run's own report never reads any of this.
 *
 * It never turns a leg's FAIL, or a hold the run recorded for any other reason, into a PASS. Anything missing or not matching leaves the leg held.
 */
const {execFile}=require('node:child_process');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {OPTIONAL_HUMAN_ROW,REVIEW_SUITES,pairDigest,readSmall}=require('./human-review-evidence.cjs');
const {ROW_ALLOWLIST,readDiagnostics}=require('./coaching-row-allowlist.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {scoreDispatch}=require('./regression-run.cjs');

const STATES=Object.freeze({
    'not-signed':'not signed yet',
    counted:'signed and scored',
    'kept-files-not-this-run':'not counted: the kept files are not the ones this run recorded',
    'worksheet-changed':'not counted: something other than an answer changed in the worksheet',
    'answers-not-finalized':'not counted: the finalizer does not accept these answers',
    'signed-result-differs':'not counted: running the finalizer again gives another result than the signed one',
    'run-held-for-another-reason':'not counted: the run also held it for a reason that a person cannot answer',
    'scorer-stopped':'not counted: the scorer stopped, because the cleanup or the files are not proven',
    'not-passing':'not counted: the finalized result is not a pass',
});
const sha=x=>createHash('sha256').update(x).digest('hex');
const HASH=/^[a-f0-9]{64}$/;
/** One worksheet line: its question's cells as written, then the two answer cells (rwtAcceptance.ts humanWorksheet, parseHumanWorksheet). */
const ANSWER=/^(\| `([a-z_]+)` \|(?:[^|]*\|){3})([^|]*)\|([^|]*)\|$/;
const parse=text=>{try{return JSON.parse(text);}catch{return null;}};

/** The unanswered worksheet these lines came from, and each answer cell in them. Whether an answer is acceptable is the finalizer's to say. */
function readWorksheet(text){
    const answers=new Map();
    const blank=text.split('\n').map(line=>{
        const m=ANSWER.exec(line);
        if(!m)return line;
        answers.set(m[2],m[3].trim());
        return `${m[1]}  |  |`;
    }).join('\n');
    return {blank,answers};
}
const REPO_ROOT=path.resolve(__dirname,'..','..','..');
/**
 * The existing finalizer (scripts/rwt-finalize-receipt.mts, what `pnpm rwt:finalize` runs) on these exact texts, in a new private folder and
 * with no credentials. Returns the text it wrote. Throws when it did not run to its end (0 PASS, 1 FAIL and 2 INCOMPLETE all wrote a result).
 */
async function runFinalizer({suite,receipt,readback,worksheet}){
    const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'nightly-finalizer-'));
    try{
        const at=name=>path.join(dir,`${suite}.${name}`);
        await Promise.all([[at('receipt.json'),receipt],[at('readback-verdicts.json'),readback],[at('human-worksheet.md'),worksheet]].map(([file,text])=>fs.writeFile(file,text,{flag:'wx',mode:0o600})));
        await new Promise((resolve,reject)=>{
            execFile(path.join(REPO_ROOT,'node_modules','.bin','tsx'),[path.join(REPO_ROOT,'scripts','rwt-finalize-receipt.mts'),'--receipt',at('receipt.json'),'--worksheet',at('human-worksheet.md'),
                '--readback',at('readback-verdicts.json')],{cwd:REPO_ROOT,timeout:120_000,env:{PATH:process.env.PATH??''}},err=>!err||[1,2].includes(err.code)?resolve():reject(err));
        });
        return await fs.readFile(at('final.json'),'utf8');
    }finally{await fs.rm(dir,{recursive:true,force:true});}
}
/** Whether the run's own published results leave nothing open for this dispatch but the questions for a person in its kept receipt. */
function onlyQuestionsOpen(disposition,suites,suite,receipt){
    const map=ROW_ALLOWLIST.get(suite),diagnostics=readDiagnostics(disposition.diagnostics,{allowlist:ROW_ALLOWLIST,dispatchSuites:suites});
    if(!diagnostics)return false;
    const asked=receipt.rows.filter(r=>r.verdict==='HUMAN').map(r=>map.get(r.step)?.id),listed=asked.filter(id=>id!==undefined).sort();
    const buckets=Object.values(diagnostics.byOwner),open=buckets.flatMap(b=>b.notPassing);
    return buckets.every(b=>b.truncated===0)&&diagnostics.unlisted===asked.length-listed.length&&open.every(r=>r.verdict==='HUMAN')
        &&JSON.stringify(open.map(r=>r.id).sort())===JSON.stringify(listed);
}

/**
 * `{state, legs, stillOpen, digests}` for one executed dispatch, or null when it has no kept files to sign. `legs` holds a result only when it counts,
 * and `stillOpen` the optional question's id when it was left blank. `root` holds the run's own artifacts (verified-run-artifacts.cjs), `signed` the
 * person's copies: of those, only the worksheet and the finalizer's result are read. `disposition` is the dispatch's own, already bound to
 * `binding` by the report. Throws when the finalizer cannot be run.
 */
async function readSignedReview({root,signed,dispatch,binding,disposition,finalize=runFinalizer}={}){
    if(!Object.hasOwn(REVIEW_SUITES,dispatch??'')||!HASH.test(disposition?.humanReview??''))return null;
    const suite=REVIEW_SUITES[dispatch],expected=DISPATCHES.find(d=>d.id===dispatch),none=state=>({state,legs:{}});
    const artifact=`nightly-human-review-${dispatch}-${binding.runId}-${binding.attempt}`;
    const read=async(dir,name)=>{try{return (await fs.lstat(path.join(dir,artifact))).isDirectory()?await readSmall(path.join(dir,artifact),name):null;}catch{return null;}};
    const [R,B,W,C,F]=['receipt.json','readback-verdicts.json','human-worksheet.md','coaching-review.json','final.json'].map(x=>`${suite}.${x}`);
    const worksheet=await read(signed,W),claimed=await read(signed,F);
    if(worksheet===null||claimed===null)return none('not-signed');
    // What the run kept, against the digest the run itself published.
    const files=new Map(await Promise.all([R,B,W,C].map(async name=>[name,await read(root,name)]))),manifest=parse(await read(root,'manifest.json'));
    if([...files.values()].includes(null)||manifest?.schema!=='nightly-human-review/v1'||manifest.dispatch!==dispatch||manifest.suite!==suite||manifest.runId!==binding.runId||
        manifest.attempt!==binding.attempt||manifest.orchestrationSha!==binding.orchestrationSha||manifest.servedSha!==binding.servedSha||
        pairDigest(Object.fromEntries([...files].map(([name,text])=>[name,sha(text)])))!==disposition.humanReview)return none('kept-files-not-this-run');
    const {blank,answers}=readWorksheet(worksheet),receipt=parse(files.get(R));
    if(blank!==files.get(W))return none('worksheet-changed');
    // The finalizer's own fresh result for exactly these files and answers. The signed copy must say the same, and is never scored.
    const finalText=await finalize({suite,receipt:files.get(R),readback:files.get(B),worksheet}),final=parse(finalText);
    if(final?.status!=='final'||!Array.isArray(final.errors)||final.errors.length)return none('answers-not-finalized');
    if(!isDeepStrictEqual(parse(claimed),final))return none('signed-result-differs');
    if(disposition.stop!==false||disposition.reason!=='scored-settled-receipts'||!onlyQuestionsOpen(disposition,expected.suites,suite,receipt))
        return none('run-held-for-another-reason');
    const score=scoreDispatch(expected,new Map([[R,files.get(R)],[B,files.get(B)],[F,finalText]]),binding.servedSha);
    if(score.stop!==null)return none('scorer-stopped');
    const legs=Object.fromEntries([...score.legs].filter(([,v])=>v.outcome==='PASS'||v.outcome==='FAIL').map(([id,v])=>[id,v.outcome]));
    if(!Object.keys(legs).length)return none('not-passing');
    return {state:'counted',legs,stillOpen:answers.get(OPTIONAL_HUMAN_ROW.observationId)===''?[ROW_ALLOWLIST.get(suite).get(OPTIONAL_HUMAN_ROW.step).id]:[],
        digests:{kept:disposition.humanReview,receipt:sha(files.get(R)),readback:sha(files.get(B)),worksheet:sha(worksheet),final:sha(finalText)}};
}
/** The finalized report's lines: a fixed sentence per dispatch, and what a counted answer gave each leg. */
function signedReviewLines(signed){
    const shown=Object.keys(REVIEW_SUITES).filter(d=>Object.hasOwn(STATES,signed?.[d]?.state??''));
    if(!shown.length)return [];
    return ['','### Answers from a person','',...shown.map(d=>{
        const legs=Object.values(DISPATCHES.find(x=>x.id===d).suites).flat().filter(id=>['PASS','FAIL'].includes(signed[d].legs?.[id]));
        return `- **${d}**: ${STATES[signed[d].state]}${signed[d].state==='counted'?` ${legs.map(id=>`${id} ${signed[d].legs[id]}`).join(', ')}. Each leg still needs its own planned checks to pass`:''}.`;
    })];
}
module.exports={STATES,readSignedReview,readWorksheet,runFinalizer,signedReviewLines};
