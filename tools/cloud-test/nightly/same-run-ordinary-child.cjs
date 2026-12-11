"use strict";
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { REPO } = require('./regression-live-executor.cjs');
const { DISPATCHES, grepFor } = require('./regression-sequence.cjs');
const { scoreDispatch } = require('./regression-run.cjs');
const { trustedNightlyKickoff } = require('./release-binding-policy.cjs');
const { ordinaryBrowserCommand } = require('./ordinary-browser-command.cjs');

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const PARENT = '.github/workflows/nightly-node.yml';
const CHILD = '.github/workflows/nightly-ordinary-journey.yml';
const DENY = reason => ({ admitted:false, reason, executed:false, qualification:'nightly-only' });
const hash = raw => createHash('sha256').update(raw).digest('hex');

/** Pin actual test checkout and the exact changed blobs, not a pathname allowlist or a main pointer. */
function inspectTestSource({ cwd, servedSha, sourceSha }) {
    if (!SHA.test(servedSha ?? '') || !SHA.test(sourceSha ?? '')) throw new Error('invalid exact source pair');
    const git = args => execFileSync('git', args, { cwd, timeout:10000, maxBuffer:4*1024*1024, stdio:['ignore','pipe','ignore'] });
    if (git(['rev-parse','HEAD']).toString().trim() !== sourceSha) throw new Error('orchestration checkout moved');
    if (git(['status','--porcelain','--untracked-files=all']).length !== 0) throw new Error('orchestration checkout is dirty');
    git(['merge-base','--is-ancestor',servedSha,sourceSha]);
    const bytes = git(['diff-tree','-r','--raw','--no-commit-id','--no-renames','--no-abbrev','-z',servedSha,sourceSha]);
    return { servedSha, sourceSha, gitDiffSha256:hash(bytes) };
}
const specFor = d => ({ spec:d.spec, grep:grepFor(d), consent:d.consent, parentRunner:d.parentRunner ?? null });
const launchFor = d => ordinaryBrowserCommand(d.id) ?? (d.parentRunner
    ? ['node','scripts/rwt-j8-parent-runner.cjs'] // Require its existing private evidence/journal provisioner; no guessed flags.
    : ['pnpm','exec','playwright','test',d.spec,'--grep',grepFor(d),'--config=playwright.deployed-live.config.ts','--project=deployed-live-chromium','--reporter=line']);

/** Dedicated same-run wrapper. Only disposable execution ports are installed; no RC writes or authority defaults. */
async function runSameRunOrdinaryChild(options = {}) {
    const { identity, reviewedBytes, reviewedDigest, ports } = options;
    if (ports?.kind !== 'disposable-http' || !['discoverServed','readServedSha','readSourcePair','readAdmission','executeReviewed'].every(key => typeof ports[key] === 'function')) {
        return DENY('same-run-runtime-not-installed');
    }
    if (identity?.repo !== REPO || identity.parent !== PARENT || identity.child !== CHILD || identity.event !== 'schedule' ||
        identity.ref !== 'refs/heads/main' || identity.protected !== true || identity.attempt !== 1 || !/^[1-9][0-9]{0,19}$/.test(String(identity.runId ?? '')) ||
        !SHA.test(identity.servedSha ?? '') || !SHA.test(identity.sourceSha ?? '') || !DIGEST.test(identity.occurrenceDigest ?? '')) {
        return DENY('same-run-identity-unverified');
    }
    const d = DISPATCHES.find(d => d.id === identity.dispatchId);
    const context = Object.freeze({ repo:identity.repo, parent:identity.parent, child:identity.child, event:identity.event,
        ref:identity.ref, protected:identity.protected, attempt:identity.attempt, runId:identity.runId,
        servedSha:identity.servedSha, sourceSha:identity.sourceSha, occurrenceDigest:identity.occurrenceDigest, dispatchId:identity.dispatchId });
    let spec, sourceProof;
    try {
        if (!d || !Buffer.isBuffer(reviewedBytes) || reviewedBytes.length > 8192 || hash(reviewedBytes) !== reviewedDigest) {
            return DENY('reviewed-test-compatibility-unverified');
        }
        if (!await trustedNightlyKickoff({ discover:ports.discoverServed, releaseSha:context.servedSha, orchestrationSha:context.sourceSha })) {
            return DENY('same-run-serving-lineage-unverified');
        }
        sourceProof = await ports.readSourcePair({ servedSha:context.servedSha, sourceSha:context.sourceSha });
        if (sourceProof?.servedSha !== context.servedSha || sourceProof.sourceSha !== context.sourceSha ||
            !DIGEST.test(sourceProof.gitDiffSha256 ?? '')) return DENY('test-source-compatibility-unverified');
        spec = specFor(d);
        if (!isDeepStrictEqual(JSON.parse(reviewedBytes.toString('utf8')), {
            schema:'nightly-test-source-compatibility/v1', source:sourceProof, dispatchId:d.id, spec,
        })) return DENY('reviewed-test-compatibility-unverified');
        const admission = await ports.readAdmission(context, reviewedDigest);
        const provider = d.claudeGrantFor ? 'synthetic-scoped-grant' : d.coaching > 0 ? 'synthetic-reviewed-provider-scope' : 'no-provider';
        if (!isDeepStrictEqual(admission, { context, reviewedDigest, boundary:'disposable-http', provider,
            coachingRequestsMax:d.coaching, writes:'run-owned-only' })) {
            return DENY('same-run-standing-or-provider-admission-missing');
        }
        if (await ports.readServedSha() !== context.servedSha) return DENY('serving-drift-before-child');
    } catch { return DENY('same-run-admission-unreadable'); }
    try {
        const result = await ports.executeReviewed({ context, spec, command:launchFor(d) });
        if (!isDeepStrictEqual(result?.context, context) || !(result?.files instanceof Map)) {
            return { ...DENY('same-run-child-artifact-mixed'), admitted:true };
        }
        const scored = scoreDispatch(d, result.files, context.servedSha);
        const post = await ports.readServedSha();
        return { admitted:true, qualification:'nightly-only', proofScope:'disposable-http', executed: !scored.stop && post === context.servedSha,
            identity:context, stopped: post !== context.servedSha ? 'serving-drift-after-child' : scored.stop,
            legs: Object.fromEntries(scored.legs), suites: scored.suites };
    } catch {
        return { ...DENY('same-run-child-unreadable'), admitted:true };
    }
}
if (require.main === module) {
    runSameRunOrdinaryChild().then(out => { process.stdout.write(`${JSON.stringify(out)}\n`); process.exitCode = 78; });
}
module.exports = { runSameRunOrdinaryChild, inspectTestSource };
