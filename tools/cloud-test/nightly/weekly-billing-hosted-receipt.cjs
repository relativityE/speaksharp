"use strict";
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { PHASES } = require('./weekly-billing-single-account.cjs');

function packWeeklyChild({ stdout, exitCode, runId, attempt, sha, servedSha, occurrenceDigest } = {}) {
    const bound = /^[1-9][0-9]{0,19}$/.test(runId ?? '') && attempt === '1' && /^[a-f0-9]{40}$/.test(sha ?? '') && /^[a-f0-9]{40}$/.test(servedSha ?? '') && /^[a-f0-9]{64}$/.test(occurrenceDigest ?? '');
    let summary = null;
    if (bound && exitCode === 0 && typeof stdout === 'string' && stdout.length <= 65536) {
        const rows = stdout.split(/\r?\n/).filter(l => l.trim().startsWith('{'));
        try {
            const result = rows.length === 1 ? JSON.parse(rows[0]) : null;
            if (isDeepStrictEqual(result, {result:'PASSED',mode:'test',livemode:false,phases:PHASES})) {
                summary = JSON.stringify(result) + '\n';
            }
        } catch { /* Invalid output is not evidence. */ }
    }
    const state = summary ? 'PASS' : 'HOLD';
    const reason = summary ? 'single-account-test-lifecycle-and-cleanup'
        : !bound ? 'invalid-run-identity' : exitCode !== 0 ? 'test-command-or-cleanup-not-proven' : 'invalid-test-summary';
    return { schema:'nightly-weekly-billing-child/v2', runId:bound ? runId : null, attempt:bound ? 1 : null,
        checkoutSha:bound ? sha : null, servedSha:bound ? servedSha : null, occurrenceDigest:bound ? occurrenceDigest : null, billingMode:'test', outcome:state, reason,
        summary, summarySha256:summary === null ? null : createHash('sha256').update(summary).digest('hex'),
        journeyResults: ['J2','J9.a'].map(leg => ({leg, scope:'shared-weekly-billing-test', outcome:state, reason})),
    };
}

/** Normalize only bytes that a future trusted exact-run/job/artifact reader has independently bound. */
function normalizeWeeklyHostedChild({ context, occurrenceDigest, artifactBytes, artifactFileDigest, trustedJob } = {}) {
    const workflow = '.github/workflows/nightly-node.yml';
    const job = 'weekly-billing-single-account';
    const runId = String(context?.parentRunId ?? '');
    if (context?.workflow !== workflow || context.repo !== 'relativityE/speaksharp' || context.attempt !== 1 ||
        trustedJob?.workflow !== workflow || trustedJob?.job !== job || trustedJob?.event !== 'schedule' ||
        String(trustedJob?.runId ?? '') !== runId || trustedJob?.attempt !== 1 || trustedJob?.sha !== context.orchestrationSha ||
        trustedJob?.artifactName !== `nightly-weekly-billing-${runId}-attempt-1` ||
        trustedJob?.status !== 'completed' || trustedJob?.conclusion !== 'success' ||
        !Buffer.isBuffer(artifactBytes) || artifactBytes.length > 65536 ||
        createHash('sha256').update(artifactBytes).digest('hex') !== artifactFileDigest) return null;
    try {
        const raw = JSON.parse(artifactBytes.toString('utf8'));
        const stdout = typeof raw?.summary === 'string' ? Buffer.from(raw.summary) : null;
        const rebuilt = packWeeklyChild({ stdout:raw?.summary, exitCode:0, runId, attempt:'1',
            sha:context.orchestrationSha, servedSha:context.releaseSha, occurrenceDigest });
        if (!stdout || rebuilt.outcome !== 'PASS' || !isDeepStrictEqual(raw, rebuilt)) return null;
        return { context, job, workflow, childRunId:runId, childAttempt:1, checkoutSha:context.orchestrationSha, servedSha:context.releaseSha,
            billingMode:'test', status:'completed', conclusion:'success', exitCode:0, stdout, stdoutDigest:raw.summarySha256 };
    } catch { return null; }
}
if (require.main === module) {
    let stdout = null;
    try {
        const size = fs.statSync(process.argv[2]).size;
        if (size <= 65536) stdout = fs.readFileSync(process.argv[2], 'utf8');
    } catch { /* No artifact body can earn a PASS. */ }
    const exitCode = /^\d{1,3}$/.test(process.argv[3] ?? '') ? Number(process.argv[3]) : null;
    const report = packWeeklyChild({ stdout, exitCode, runId:process.env.GITHUB_RUN_ID,
        attempt:process.env.GITHUB_RUN_ATTEMPT, sha:process.env.GITHUB_SHA,
        servedSha:process.env.NIGHTLY_CHILD_RELEASE_SHA,
        occurrenceDigest:process.env.NIGHTLY_CHILD_APPROVED_OCCURRENCE_SHA256 });
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = report.outcome === 'PASS' ? 0 : 1;
}
module.exports = { packWeeklyChild, normalizeWeeklyHostedChild };
