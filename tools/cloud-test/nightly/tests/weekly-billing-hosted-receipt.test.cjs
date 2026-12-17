"use strict";
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { COMMAND, PHASES } = require('../weekly-billing-single-account.cjs');
const { packWeeklyChild } = require('../weekly-billing-hosted-receipt.cjs');
const sha = 'a'.repeat(40);
const servedSha = 'c'.repeat(40);
const summary = Object.freeze({ result:'PASSED',mode:'test',livemode:false,phases:PHASES });
const args = { runId:'123',attempt:'1',sha,servedSha,occurrenceDigest:'b'.repeat(64),exitCode:0,stdout:`internal account information ignored\n${JSON.stringify(summary)}\n` };

test('only the exact successful TEST summary is retained and hashes bind the two shared report rows', () => {
    const report = packWeeklyChild(args);
    assert.equal(report.outcome,'PASS');
    assert.equal(report.runId,'123');
    assert.equal(report.attempt,1);
    assert.equal(report.checkoutSha,sha);
    assert.equal(report.servedSha,servedSha);
    assert.equal(report.occurrenceDigest,args.occurrenceDigest);
    assert.deepEqual(JSON.parse(report.summary),summary);
    assert.equal(report.summarySha256,createHash('sha256').update(report.summary).digest('hex'));
    assert.deepEqual(report.journeyResults.map(x=>x.leg),['J2','J9.a']);
    assert.ok(!JSON.stringify(report).includes('internal account information'));
});
test('failed cleanup/exit, rerun, live mode, duplicate or wrong receipt does not emit a summary and both rows show HOLD', () => {
    for (const edit of [{exitCode:1},{attempt:'2'},{occurrenceDigest:'unconfigured'},{stdout:JSON.stringify({...summary,livemode:true})},
        {stdout:args.stdout+JSON.stringify(summary)},{stdout:JSON.stringify({...summary,phases:PHASES.slice(1)})}]) {
        const r=packWeeklyChild({...args,...edit});
        assert.equal(r.outcome,'HOLD');
        assert.equal(r.summary,null);
        assert.equal(r.summarySha256,null);
        assert.ok(r.journeyResults.every(x=>x.outcome==='HOLD'));
    }
});
test('paired workflow_call is same-run TEST-only, hard-disabled at caller and closed before credentials', () => {
    const base = path.resolve(__dirname,'../../../../.github/workflows');
    const parent = fs.readFileSync(path.join(base,'nightly-node.yml'),'utf8');
    const child = fs.readFileSync(path.join(base,'nightly-stripe-test-qualification.yml'),'utf8');
    const [,caller] = parent.split('\n  weekly-billing-single-account:');
    assert.match(caller,/^    if: \$\{\{ false \}\}$/m);
    assert.match(caller,/uses: \.\/\.github\/workflows\/nightly-stripe-test-qualification\.yml/);
    assert.match(caller,/reviewed_occurrence_sha256: 'unconfigured'/);
    // The parent's only schedule is the default-off daily cron (pinned in same-run-ordinary-child.test.cjs); the
    // called child still has none, and neither inherits secrets.
    assert.doesNotMatch(child,/^  schedule:|cron:|secrets: inherit/m);
    assert.doesNotMatch(parent,/secrets: inherit/m);
    assert.deepEqual([...parent.matchAll(/cron: '([^']+)'/g)].map(m => m[1]), ['0 3 * * *']);
    assert.match(child,/^on:\n  workflow_call:/m);
    assert.match(child,/github\.workflow_ref == 'relativityE\/speaksharp\/\.github\/workflows\/nightly-node\.yml@refs\/heads\/main'/);
    assert.match(child,/github\.event_name == 'schedule'/);
    assert.match(child,/inputs.orchestration_sha == github.sha/);
    assert.doesNotMatch(child,/matrix|monday|sk_live_|secrets\.STRIPE_SECRET_KEY|continue-on-error/i);
    assert.equal((child.match(/scripts\/billing-qualification\/qualify\.ts/g) ?? []).length,1);
    assert.ok(child.replace(/\\\s*\n\s*/g,' ').replace(/\s+/g,' ').includes(COMMAND.join(' ')));
    assert.ok(child.indexOf('node tools/cloud-test/nightly/hosted-stripe-admission.cjs') < child.indexOf('STRIPE_SECRET_KEY:'));
    assert.match(child,/always\(\).*steps\.qualification\.outcome/);
    assert.deepEqual([...child.matchAll(/secrets\.([A-Z_]+)/g)].map(m=>m[1]),
        ['STRIPE_TEST_SECRET_KEY','STRIPE_TEST_WEBHOOK_SECRET','STRIPE_TEST_PRO_PRICE_ID']);
});

test('raw artifact consumes only independently bound same-run first-attempt workflow/job and exact occurrence digest', () => {
    const { normalizeWeeklyHostedChild } = require('../weekly-billing-hosted-receipt.cjs');
    const artifactBytes = Buffer.from(JSON.stringify(packWeeklyChild(args)));
    const context = { repo:'relativityE/speaksharp',workflow:'.github/workflows/nightly-node.yml',
        parentRunId:123,attempt:1,releaseSha:servedSha,orchestrationSha:sha,slot:'2026-12-11T03:00:00Z' };
    const trustedJob = { workflow:context.workflow,job:'weekly-billing-single-account',event:'schedule',runId:123,
        attempt:1,sha, artifactName:'nightly-weekly-billing-123-attempt-1',status:'completed',conclusion:'success' };
    const read = {context,occurrenceDigest:args.occurrenceDigest,artifactBytes,artifactFileDigest:createHash('sha256').update(artifactBytes).digest('hex'),trustedJob};
    assert.equal(normalizeWeeklyHostedChild(read).childRunId,'123');
    for (const change of [{releaseSha:sha},{orchestrationSha:servedSha}]) {
        assert.equal(normalizeWeeklyHostedChild({...read,context:{...context,...change}}),null);
    }
    for (const bad of [{sha:servedSha},{event:'workflow_dispatch'},{runId:124},{attempt:2},{conclusion:'failure'},{artifactName:'other'}]) {
        assert.equal(normalizeWeeklyHostedChild({...read,trustedJob:{...trustedJob,...bad}}),null);
    }
    assert.equal(normalizeWeeklyHostedChild({...read,occurrenceDigest:'c'.repeat(64)}),null);
    assert.equal(normalizeWeeklyHostedChild({...read,artifactBytes:Buffer.concat([artifactBytes,Buffer.from('\n')])}),null);
});
