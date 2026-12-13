"use strict";
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const SHA=/^[a-f0-9]{40}$/;
const isEditorialPath=(file)=>file==='README.md'||/^product_release\/(?:[\w.-]+\/)*[\w.-]+\.md$/.test(file);
const RELEASE_RECEIPT=/^product_release\/release-records\/([a-f0-9]{40})-(candidate|live)-run([1-9]\d{0,15})-([1-9]\d{0,3})\.json$/;

/** Carry an approved test-source pair through editorial-only main changes, never product or runner changes. */
function readReviewedSourcePair({cwd,servedSha,currentSha,approvedSha}) {
    if (![servedSha,currentSha,approvedSha].every(s=>SHA.test(s??''))) throw Error('invalid-reviewed-source-boundary');
    const git=args=>execFileSync('git',args,{cwd,timeout:10000,maxBuffer:4*1024*1024,stdio:['ignore','pipe','ignore']});
    if(git(['rev-parse','HEAD']).toString().trim()!==currentSha)throw Error('current-test-source-checkout-moved');
    if(git(['status','--porcelain','--untracked-files=all']).length)throw Error('current-test-source-dirty');
    git(['merge-base','--is-ancestor',servedSha,approvedSha]);
    git(['merge-base','--is-ancestor',approvedSha,currentSha]);
    const changes=git(['diff','--no-renames','--raw','-z',approvedSha,currentSha,'--']).toString().split('\0');
    if(changes.pop()!==''||changes.length%2)throw Error('approved-test-source-diff-unreadable');
    for(let i=0;i<changes.length;i+=2){
        const header=changes[i],file=changes[i+1];
        if(!/^:(?:100644|000000) (?:100644|000000) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(header))throw Error('approved-test-source-runtime-changed');
        if(isEditorialPath(file))continue;
        const m=RELEASE_RECEIPT.exec(file);
        // The docs refresh may add one immutable evidence record. Existing evidence
        // must not be edited or deleted, and unrecognized JSON remains runtime input.
        if(!m||!header.startsWith(':000000 100644 ')||!header.endsWith(' A'))
            throw Error('approved-test-source-runtime-changed');
        const {record}=JSON.parse(git(['show',`${currentSha}:${file}`]).toString());
        if(record?.schemaVersion!==2||record.releaseSha!==m[1]||record.phase!==m[2]||
            String(record.recordRun?.runId)!==m[3]||String(record.recordRun?.attempt)!==m[4])
            throw Error('approved-test-source-receipt-unverified');
    }
    const raw=git(['diff-tree','-r','--raw','--no-commit-id','--no-renames','--no-abbrev','-z',servedSha,approvedSha]);
    return {servedSha,sourceSha:approvedSha,gitDiffSha256:createHash('sha256').update(raw).digest('hex')};
}
module.exports={readReviewedSourcePair};
