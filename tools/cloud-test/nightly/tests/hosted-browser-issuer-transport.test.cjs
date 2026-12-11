"use strict";
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../prepare-hosted-browser-admission.cjs');

const repo = 'relativityE/speaksharp';
const release = 'b'.repeat(40), head = 'a'.repeat(40), pin = 'd'.repeat(40);
const publicUrl = 'https://speaksharp-public.vercel.app/';
const github = 'https://api.github.com/repos/' + repo;
const compare = github + '/compare/' + release + '...main';
const approval = github + '/contents/tools/cloud-test/config/nightly/reviewed-nightly-manual-once.json?ref=' + pin;
const attempt = github + '/actions/runs/400/attempts/1';
const env = { GH_TOKEN:'fake-test-token', NIGHTLY_REVIEWED_POLICY_SHA256:'e'.repeat(64),
    NIGHTLY_REVIEWED_TEST_PAIRS_SHA256:'f'.repeat(64), NIGHTLY_AUTHORITY_COMMIT:pin,
    NIGHTLY_PARENT_ADMISSION:'reviewed', NIGHTLY_KICKOFF_MODE:'full-once',
    NIGHTLY_EXPECTED_RELEASE_SHA:release, NIGHTLY_APPROVAL_NONCE:'c'.repeat(64),
    NIGHTLY_MANUAL_APPROVAL_SHA256:'e'.repeat(64), RUNNER_TEMP:'/test-fixture-never-used',
    GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:repo,
    GITHUB_WORKFLOW_REF:repo+'/.github/workflows/nightly-node.yml@refs/heads/main',
    GITHUB_EVENT_NAME:'workflow_dispatch', GITHUB_REF:'refs/heads/main',
    GITHUB_REF_PROTECTED:'true', GITHUB_RUN_ATTEMPT:'1', GITHUB_RUN_ID:'400',
    GITHUB_SHA:head };

async function exerciseReadPath(t, compareBody) {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push([url,options?.method??'GET']);
        if(url===publicUrl)return new Response('<script>window.__APP_RELEASE__="'+release+'";</script>');
        if(url===compare)return Response.json(compareBody);
        if(url===approval)return Response.json({type:'file',encoding:'base64',content:'e30=',size:2});
        if(url===attempt)return Response.json({});
        throw Error('Unexpected request during read-only issuer regression');
    });
    const result = await run(env);
    return {calls,result};
}

test('full-once issuer reads the served SHA comparison before reading the approval and attempt', async t => {
    const {calls,result} = await exerciseReadPath(t,{status:'ahead',behind_by:0,base_commit:{sha:release}});
    assert.deepEqual(calls,[publicUrl,compare,approval,attempt].map(url=>[url,'GET']));
    assert.equal(result.admitted,false); // Deliberately invalid attempt, so no reservation or filesystem setup.
});

test('a real compare response that disagrees with main stops before reading the approval', async t => {
    const {calls,result} = await exerciseReadPath(t,{status:'diverged',behind_by:1,base_commit:{sha:release}});
    assert.deepEqual(calls,[[publicUrl,'GET'],[compare,'GET']]);
    assert.equal(result.reason,'nightly-parent-manual-approval-unavailable');
});

test('only a same-repo, literal SHA-to-main GET can use triple dots', async t => {
    const { makeGh } = require('../prepare-hosted-browser-admission.cjs');
    const remote = t.mock.method(globalThis,'fetch',async()=>Response.json({status:'ahead'}));
    const api=makeGh('fake-test-token');
    const prefix='/repos/'+repo;
    const exact=prefix+'/compare/'+release+'...main';
    for(const [method,path,body] of [
        ['POST',exact], ['GET',exact,{}],
        ['GET',exact+'?per_page=1'], ['GET',exact.replace('...','..')],
        ['GET',exact.replace('main','review')], ['GET',exact.replace(release,'short')],
        ['GET',exact.replace(repo,'another/speaksharp')],
        ['GET',prefix+'/contents/../main'], ['GET',prefix+'/contents/%2e%2e/main']
    ])await assert.rejects(api(method,path,body),/nightly-authority-endpoint/);
    assert.equal(remote.mock.callCount(),0);
    assert.deepEqual(await api('GET',exact),{status:'ahead'});
    assert.equal(remote.mock.callCount(),1);
});
