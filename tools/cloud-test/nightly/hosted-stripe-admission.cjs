"use strict";
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {readHostedOccurrence}=require('./hosted-occurrence.cjs');
const SHA=/^[a-f0-9]{40}$/;
const HEX=/^[a-f0-9]{64}$/;

function admittedStripeTest({occurrence,servedSha,bytes,pinnedDigest}={}) {
    if (occurrence?.repo!=='relativityE/speaksharp'||occurrence?.workflow!=='.github/workflows/nightly-node.yml'||
        occurrence?.name!=='schedule'||occurrence?.ref!=='refs/heads/main'||occurrence.refProtected!==true||
        occurrence.attempt!==1||!SHA.test(occurrence.sha??'')||!SHA.test(servedSha??'')||
        !/^[1-9]\d{0,15}$/.test(occurrence.runId??'')||
        !Buffer.isBuffer(bytes)||bytes.length>8192||!HEX.test(pinnedDigest??'')||
        createHash('sha256').update(bytes).digest('hex')!==pinnedDigest) return false;
    try {
        const grant=JSON.parse(bytes.toString('utf8'));
        return SHA.test(grant.stateCommit??'')&&isDeepStrictEqual(grant,{
            schema:'nightly-stripe-test-reservation/v1',runId:occurrence.runId,attempt:1,orchestrationSha:occurrence.sha,
            servedSha,slot:occurrence.slot,stateCommit:grant.stateCommit,provider:'stripe-test-mode',
            sharedBy:['J2','J9'],maxRunOwnedCustomers:1,liveCharges:false,
        });
    } catch {return false;}
}
module.exports={admittedStripeTest};
if(require.main===module)(async()=>{
    const env=process.env;
    if(!env.GH_TOKEN||!path.isAbsolute(env.RUNNER_TEMP??''))return false;
    const checkoutSha=execFileSync('git',['rev-parse','HEAD'],{timeout:10_000,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    if(checkoutSha!==env.NIGHTLY_CHILD_SOURCE_SHA)return false;
    const release=await import('../../../scripts/production-release-policy.mjs');
    const seen=await readHostedOccurrence({env,checkoutSha,readGithub:release.readGithub});
    if(!seen.admitted)return false;
    const file=path.join(env.RUNNER_TEMP,'nightly-stripe-admission','reservation.json');
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>8192)return false;
    const bytes=await fs.readFile(file);
    const servedSha=env.NIGHTLY_CHILD_RELEASE_SHA;
    if(!admittedStripeTest({occurrence:seen.occurrence,servedSha,bytes,pinnedDigest:env.NIGHTLY_CHILD_APPROVED_OCCURRENCE_SHA256}))
        return false;
    const observed=await release.discoverServedRelease();
    return observed.allowed===true&&observed.releaseSha===servedSha;
})().then(ok=>{
    process.stdout.write(ok?'Stripe TEST admission verified; no product credit.\n':'HOLD: protected Stripe TEST admission unverified.\n');
    process.exitCode=ok?0:78;
}).catch(()=>{
    process.stdout.write('HOLD: protected Stripe TEST admission unavailable.\n');
    process.exitCode=78;
});
