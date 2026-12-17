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
    NIGHTLY_PARENT_ADMISSION:'reviewed', NIGHTLY_KICKOFF_MODE:'full-once', NIGHTLY_RUN_OWNED_BROWSER:'enabled',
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

test('verified manual occurrence reserves the slot through the real GitHub transport',async t=>{
    const {createHash}=require('node:crypto');
    const {verifyManualOccurrence}=require('../manual-occurrence.cjs');
    const {claimHostedNight}=require('../nightly-state-claim.cjs');
    const {makeGh}=require('../prepare-hosted-browser-admission.cjs');
    const workflow='.github/workflows/nightly-node.yml',ref='refs/heads/main';
    const nonce='c'.repeat(64),actor={id:42};
    const arrived='2026-12-12T03:10:00Z';
    const bytes=Buffer.from(JSON.stringify({schema:'nightly-manual-once/v1',actorId:actor.id,
        checkoutSha:head,servedSha:release,nonce,notBefore:'2026-12-12T03:00:00Z',notAfter:'2026-12-12T03:45:00Z'}));
    const manual=verifyManualOccurrence({binding:{repo,workflow,ref,refProtected:true,attempt:1,
        runId:'400',checkoutSha:head,servedSha:release},
        run:{id:400,run_attempt:1,event:'workflow_dispatch',status:'in_progress',head_branch:'main',
            head_sha:head,path:workflow,repository:{full_name:repo},head_repository:{full_name:repo},
            actor,triggering_actor:actor,created_at:arrived},
        inputs:{mode:'full-once',approval_nonce:nonce,expected_release_sha:release},
        bytes,digest:createHash('sha256').update(bytes).digest('hex'),now:Date.parse(arrived)});
    assert.equal(manual.admitted,true);
    const pinnedRoot='1'.repeat(40),old='2'.repeat(40),oldTree='3'.repeat(40);
    const nextTree='4'.repeat(40),nextCommit='5'.repeat(40),policyDigest='b'.repeat(64);
    const stateRef='refs/heads/nightly-regression-state';
    const requests=[
        ['GET','/git/ref/heads/nightly-regression-state',{ref:stateRef,object:{type:'commit',sha:old}}],
        ['GET','/compare/'+pinnedRoot+'...'+old,{status:'ahead',behind_by:0,base_commit:{sha:pinnedRoot}}],
        ['GET','/git/commits/'+old,{sha:old,tree:{sha:oldTree}}],
        ['GET','/git/trees/'+oldTree+'?recursive=1',{sha:oldTree,truncated:false,tree:[]}],
        ['POST','/git/trees',{sha:nextTree}],
        ['POST','/git/commits',{sha:nextCommit,tree:{sha:nextTree},parents:[{sha:old}]}],
        ['PATCH','/git/'+stateRef,{}],
        ['GET','/git/ref/heads/nightly-regression-state',{ref:stateRef,object:{type:'commit',sha:nextCommit}}]
    ];
    const calls=[];
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        const [method,path,response]=requests[calls.length];
        assert.equal(url,github+path);
        assert.equal(options.method,method);
        calls.push([method,path,options.body===undefined?undefined:JSON.parse(options.body)]);
        return Response.json(response);
    });
    const result=await claimHostedNight({occurrence:manual.occurrence,servedSha:release,policyDigest,
        pinnedRoot,api:makeGh('fake-test-token')});
    assert.equal(result.admitted,true,result.reason);
    assert.equal(result.stateCommit,nextCommit);
    assert.equal(calls.length,requests.length);
    assert.equal(calls[1][2],undefined);
    assert.equal(calls[4][2].tree[0].path,'occurrence/2026-12-12-run-400.json');
    assert.deepEqual(calls[6][2],{sha:nextCommit,force:false});
});

test('only literal same-repo, bodyless GET comparisons can use triple dots', async t => {
    const { makeGh } = require('../prepare-hosted-browser-admission.cjs');
    const remote = t.mock.method(globalThis,'fetch',async()=>Response.json({status:'ahead'}));
    const api=makeGh('fake-test-token');
    const prefix='/repos/'+repo;
    const exact=prefix+'/compare/'+release+'...main';
    const state=prefix+'/compare/'+release+'...'+head;
    for(const [method,path,body] of [
        ['POST',exact], ['GET',exact,{}], ['PATCH',state], ['GET',state,{}],
        ['GET',state.replace(head,head.slice(1))], ['GET',state+'/extra'],
        ['GET',exact+'?per_page=1'], ['GET',exact.replace('...','..')],
        ['GET',exact.replace('main','review')], ['GET',exact.replace(release,'short')],
        ['GET',exact.replace(repo,'another/speaksharp')],
        ['GET',prefix+'/contents/../main'], ['GET',prefix+'/contents/%2e%2e/main']
    ])await assert.rejects(api(method,path,body),/nightly-authority-endpoint/);
    assert.equal(remote.mock.callCount(),0);
    assert.deepEqual(await api('GET',exact),{status:'ahead'});
    assert.deepEqual(await api('GET',state),{status:'ahead'});
    assert.equal(remote.mock.callCount(),2);
});

test('a disabled run-owned browser runner is refused before any GitHub read or slot claim', async t => {
    for (const value of [undefined, '', 'disabled', 'ENABLED']) {
        const calls = [];
        t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url); throw Error('no request expected'); });
        const result = await run({ ...env, NIGHTLY_RUN_OWNED_BROWSER: value });
        assert.deepEqual(result, { admitted: false, reason: 'nightly-run-owned-browser-disabled' });
        assert.deepEqual(calls, []);
        t.mock.restoreAll();
    }
});

test('a scheduled run refuses before any read or claim unless NIGHTLY_SCHEDULE_RUN is exactly "enabled"', async t => {
    // GitHub expression equality ignores case, so the workflow gate lets ENABLED through; this check does not.
    const scheduled = { ...env, GITHUB_EVENT_NAME: 'schedule', NIGHTLY_KICKOFF_MODE: '' };
    for (const value of [undefined, '', 'ENABLED', 'Enabled', 'enabled ', 'true']) {
        const calls = [];
        t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url); throw Error('no request expected'); });
        const result = await run({ ...scheduled, NIGHTLY_SCHEDULE_RUN: value });
        assert.deepEqual(result, { admitted: false, reason: 'nightly-schedule-disabled' }, String(value));
        assert.deepEqual(calls, []);
        t.mock.restoreAll();
    }
    // Negative control: the exact value passes this check (the run then stops later, at its first GitHub read).
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url); throw Error('stop at first read'); });
    const r = await run({ ...scheduled, NIGHTLY_SCHEDULE_RUN: 'enabled' });
    assert.notEqual(r.reason, 'nightly-schedule-disabled');
    assert.ok(calls.length > 0);
    t.mock.restoreAll();
    // A manual dispatch is governed by its own approval, not by the schedule switch.
    const manual = await exerciseReadPath(t, { status: 'identical', ahead_by: 0, behind_by: 0 });
    assert.notEqual(manual.result.reason, 'nightly-schedule-disabled');
});
