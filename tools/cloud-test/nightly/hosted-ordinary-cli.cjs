"use strict";
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {ordinaryBrowserCommand}=require('./ordinary-browser-command.cjs');
const {inspectTestSource}=require('./same-run-ordinary-child.cjs');
const {runHostedOrdinary}=require('./hosted-ordinary-entry.cjs');
const {launchDiagnosis}=require('./launch-diagnosis.cjs');
const {DISPATCHES}=require('./regression-sequence.cjs');
const {ORDINARY_ROW_ALLOWLIST,rowDiagnostics,hasDiagnostics}=require('./coaching-row-allowlist.cjs');

const HEX=/^[a-f0-9]{64}$/;
const digest=raw=>createHash('sha256').update(raw).digest('hex');
const refused=reason=>({admitted:false,executed:false,reason,qualification:'nightly-only'});

/** The only accepted authority is the protected parent's exact attempt-and-leg reservation artifact. */
async function readAuthority(env) {
    if (!path.isAbsolute(env.RUNNER_TEMP ?? '') || !HEX.test(env.NIGHTLY_OCCURRENCE_SHA256 ?? '') ||
        !HEX.test(env.NIGHTLY_TEST_COMPATIBILITY_SHA256 ?? '')) return null;
    const home=path.join(env.RUNNER_TEMP,'nightly-admission',env.NIGHTLY_JOURNEY_DISPATCH);
    const read=async (name,expected)=>{
        const file=path.join(home,name);
        const st=await fs.lstat(file);
        if (!st.isFile()||st.nlink!==1||st.size<1||st.size>8192) return null;
        const bytes=await fs.readFile(file);
        return digest(bytes)===expected?JSON.parse(bytes.toString('utf8')):null;
    };
    try {
        const [claim,pair]=await Promise.all([
            read('reservation.json',env.NIGHTLY_OCCURRENCE_SHA256),
            read('test-compatibility.json',env.NIGHTLY_TEST_COMPATIBILITY_SHA256),
        ]);
        if (!claim||!pair) return null;
        return {home,claim,pair};
    } catch { return null; }
}

async function runCli(env=process.env,cwd=process.cwd()) {
    const id=env.NIGHTLY_JOURNEY_DISPATCH;
    const checkoutSha=env.NIGHTLY_ORCHESTRATION_SHA;
    const servedSha=env.NIGHTLY_SERVED_SHA;
    const command=ordinaryBrowserCommand(id);
    if (!command||!env.GH_TOKEN) return refused('unsupported-hosted-dispatch-or-no-github-reader');
    const artifact=await readAuthority(env);
    if (!artifact) return refused('protected-nightly-reservation-artifact-unavailable');
    let pair;
    try { pair=inspectTestSource({cwd,servedSha,sourceSha:checkoutSha}); }
    catch { return refused('nightly-checkout-or-source-pair-unverified'); }
    if (!isDeepStrictEqual(artifact.pair,{schema:'nightly-browser-spec-pair/v1', ...pair, dispatchId:id, command})) {
        return refused('nightly-reviewed-browser-command-mismatch');
    }
    const release=await import('../../../scripts/production-release-policy.mjs');
    const ports={
        readGithub:release.readGithub,
        discoverServed:()=>release.discoverServedRelease(),
        isAncestor:(served,source)=>{
            if (served!==servedSha||source!==checkoutSha) return false;
            try { execFileSync('git',['merge-base','--is-ancestor',served,source],{cwd,timeout:10_000,stdio:'ignore'}); return true; }
            catch { return false; }
        },
        readServedSha:async()=>{const r=await release.verifyServedRelease(servedSha);return r.allowed?r.releaseSha:r.observedSha;},
        async readAdmission(identity) {
            const exact={schema:'nightly-run-owned-browser-reservation/v1',...identity,domain:env.LIVE_TEST_EMAIL_DOMAIN,
                allowedWrites:'run-owned-account-only',coachProvider:'none',maxCreates:1,testPairSha256:env.NIGHTLY_TEST_COMPATIBILITY_SHA256};
            if (!isDeepStrictEqual(exact,artifact.claim)) return null;
            const {schema,testPairSha256,...admission}=exact;
            void schema; void testPairSha256;
            return admission;
        },
        async reserve(identity) {
            // The parent granted this single use. Reruns fail the server attempt check; repeated calls
            // in the same job fail this exclusive marker before any product operation.
            try {
                await fs.writeFile(path.join(artifact.home,'used-'+identity.dispatchId),'used\n',{flag:'wx',mode:0o600});
                return true;
            } catch { return false; }
        },
        async settle({identity,files}) {
            // Owned setup/cleanup and in-browser assertions are in the raw receipt. Hosted provider-side
            // telemetry verification is a separate port, so this path must not declare full acceptance.
            return {identity,files};
        },
    };
    return publishOrdinary(await runHostedOrdinary({env,cwd,checkoutSha,servedSha,dispatchId:id,ports}),id);
}

/**
 * The uploaded disposition. Never publish raw rows (including arbitrary text) from this executable.
 *
 * `dispatchId` is the leg this job was admitted for. With it, non-passing rows of that dispatch's own suites are named by
 * their fixed reviewed ids (coaching-row-allowlist.cjs ORDINARY_ROW_ALLOWLIST). The diagnosis is rebuilt here from
 * `assertion` and `verdict` alone, so nothing a receipt or an upstream result carries can reach the upload. It is
 * diagnostics only: `legs`, `cleanup`, `reason`, the exit code and the next-leg decision never read it.
 */
function publishOrdinary(result,dispatchId) {
    const legs=Object.fromEntries(Object.entries(result.legs??{}).map(([leg,value])=>[
        leg, value.outcome==='FAIL'?'FAIL':'HOLD',
    ]));
    const cleanup = !result.executed ? 'not-run'
        : result.stop === null && Object.keys(legs).length > 0 ? 'verified' : 'unverified';
    const dispatch = typeof dispatchId === 'string' ? DISPATCHES.find(d => d.id === dispatchId) : undefined;
    const diagnostics = rowDiagnostics(result.executed === true ? result.suites : null,
        {allowlist:ORDINARY_ROW_ALLOWLIST, dispatchSuites:dispatch?.suites});
    return {admitted:result.admitted,executed:result.executed,identity:result.identity??null,
        qualification:'nightly-only',cleanup,
        reason:result.reason??(cleanup !== 'verified'?'cleanup-or-receipt-unverified':'provider-side-readback-not-installed'),legs,
        ...(hasDiagnostics(diagnostics) ? {diagnostics} : {}),
        // Re-reduced at the upload boundary to the fixed content-free shape.
        ...('launchReason' in result ? launchDiagnosis({reason:result.launchReason,launch:result.launch}) : {})};
}

if (require.main===module) runCli().then(r=>{
    process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exitCode=r.executed&&r.cleanup==='verified'?0:78;
}).catch(()=>{
    process.stdout.write(`${JSON.stringify(refused('hosted-nightly-entry-error'))}\n`);
    process.exitCode=78;
});

module.exports={runCli,publishOrdinary};
