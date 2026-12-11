"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const {readHostedOccurrence} = require('../hosted-occurrence.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const sha = 'a'.repeat(40);
const env = {
    GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:REPO, GITHUB_WORKFLOW_REF:`${REPO}/${WORKFLOW}@refs/heads/main`,
    GITHUB_EVENT_NAME:'schedule', GITHUB_REF:'refs/heads/main', GITHUB_REF_PROTECTED:'true',
    GITHUB_RUN_ATTEMPT:'1', GITHUB_RUN_ID:'501', GITHUB_SHA:sha,
};
const run = {
    id:501, run_attempt:1, repository:{full_name:REPO}, head_repository:{full_name:REPO}, event:'schedule',
    head_branch:'main', head_sha:sha, path:WORKFLOW, status:'in_progress', created_at:'2026-12-10T03:06:42Z',
};
test('scheduled job is corroborated with GitHub for this exact attempt and source', async () => {
    const seen = [];
    const r = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async p=>{seen.push(p);return run;}});
    assert.deepEqual(seen,['/repos/relativityE/speaksharp/actions/runs/501/attempts/1']);
    assert.deepEqual(r.occurrence,{repo:REPO,workflow:WORKFLOW,name:'schedule',ref:'refs/heads/main',
        refProtected:true,runId:'501',attempt:1,slot:'2026-12-10T03:00:00Z',sha});
});
test('manual, unprotected, reused or external jobs make no GitHub request', async () => {
    for (const extra of [
        {GITHUB_EVENT_NAME:'workflow_dispatch'}, {GITHUB_REF_PROTECTED:'false'}, {GITHUB_RUN_ATTEMPT:'2'},
        {GITHUB_REPOSITORY:'outside/repo'}, {GITHUB_RUN_ID:'501/../../foo'}, {GITHUB_SHA:'b'.repeat(40)},
    ]) {
        const r = await readHostedOccurrence({env:{...env,...extra},checkoutSha:sha,
            readGithub:async()=>assert.fail('untrusted input must not reach GitHub')});
        assert.equal(r.reason,'untrusted-hosted-environment');
    }
});
test('wrong GitHub row, fork, early slot and unreadable metadata fail closed', async () => {
    for (const extra of [
        {run_attempt:2}, {event:'workflow_dispatch'}, {head_sha:'b'.repeat(40)},
        {status:'completed'}, {path:'.github/workflows/canary.yml'}, {head_repository:{full_name:'outside/repo'}},
    ]) {
        const x = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>({...run,...extra})});
        assert.equal(x.reason,'github-attempt-disagrees');
    }
    const early = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>({...run,created_at:'2026-12-10T02:59:59Z'})});
    assert.equal(early.reason,'github-schedule-slot-unverified');
    const unreadable = await readHostedOccurrence({env,checkoutSha:sha,readGithub:async()=>{throw Error('private response details');}});
    assert.deepEqual(unreadable,{admitted:false,reason:'github-attempt-unreadable'});
});
