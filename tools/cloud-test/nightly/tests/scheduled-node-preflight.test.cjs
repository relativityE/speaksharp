"use strict";
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {test} = require('node:test');
const {buildManualPreflight, buildDeployedPreflight, PLANNED_PARENT} = require('../scheduled-node-parent.cjs');
const {ALL_LEGS} = require('../journey-plan.cjs');
const sha = 'a'.repeat(40);
const before = 'b'.repeat(40);
test('default nightly preflight pins the trusted deployed revision separately from the newer orchestration checkout', async () => {
    const calls = [];
    const report = await buildDeployedPreflight({
        checkoutSha:sha,
        discover:async () => { calls.push('discover'); return {allowed:true,state:'SERVED',releaseSha:before}; },
        isAncestor:async (served, checkout) => { calls.push([served, checkout]); return true; },
    });
    assert.deepEqual(calls, ['discover', [before, sha]]);
    assert.deepEqual(report.binding, {state:'MATCH',reason:null,servedSha:before});
    assert.equal(report.checkoutSha, sha);
    assert.equal(report.expectedSha, null);
    assert.equal(report.admission, 'HOLD');
    assert.equal(report.dispatched, false);
    assert.equal(report.executed, 0);
    assert.equal(report.required, 23);
    assert.equal(report.journeys.length, 9);
});
test('nightly discovery holds on untrusted and incompatible deployments, and an explicit expected release remains strict', async () => {
    const discover = async () => ({allowed:true,state:'SERVED',releaseSha:before});
    const incompatible = await buildDeployedPreflight({checkoutSha:sha,discover,isAncestor:async()=>false});
    assert.equal(incompatible.binding.reason,'served-release-not-ancestor-of-checkout');
    const untrusted = await buildDeployedPreflight({
        checkoutSha:sha,discover:async()=>({allowed:false,state:'HOLD',reason:'served-not-on-main'}),
        isAncestor:async()=>assert.fail('untrusted release must not reach checkout verification'),
    });
    assert.equal(untrusted.binding.reason,'served-not-on-main');
    const exact = await buildManualPreflight({expectedSha:before,checkoutSha:sha,readServed:async()=>assert.fail('exact mismatch must not read live')});
    assert.equal(exact.binding.reason,'checkout-sha-mismatch');
});
test('verified serving identity opens no runtime, with all required and excluded legs enumerated', async () => {
    const calls = [];
    const r = await buildManualPreflight({ expectedSha:sha, checkoutSha:sha, readServed:async expected => {
        calls.push(expected); return { allowed:true, releaseSha:sha };
    }});
    assert.deepEqual(calls,[sha]);
    assert.deepEqual(r.binding,{state:'MATCH',reason:null,servedSha:sha});
    assert.equal(r.admission,'HOLD');
    assert.equal(r.scheduled,false);
    assert.equal(r.dispatched,false);
    assert.equal(r.executed,0);
    assert.equal(r.required,23);
    assert.equal(r.journeys.length,9);
    const rows = r.journeys.flatMap(j=>j.subtests);
    assert.deepEqual(rows.map(l=>l.id), ALL_LEGS.map(l=>l.id));
    assert.deepEqual(rows.filter(l=>!l.required).map(l=>l.id),['J9.b']);
    assert.ok(rows.every(l=>l.outcome==='NOT RUN' && l.missing));
    assert.deepEqual(r.sourceWiring.stagedDisabledBrowser,
        ['J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c']);
    assert.deepEqual(r.sourceWiring.missingHosted,
        ['J1.a','J1.b','J1.c','J1.d','J1.e','J1.f','J2','J3.a','J3.b','J7.d','J8.a','J8.b','J8.c','J9.a']);
    assert.deepEqual(r.sourceWiring.excluded,['J9.b']);
    assert.equal(r.sourceWiring.stagedDisabledBrowser.length+r.sourceWiring.missingHosted.length,r.required);
    assert.match(rows.find(l=>l.id==='J1.f').entrypoint,/billing-local-stack-journey[.]yml: account_deletion/);
});
test('invalid binding makes no service read; exact stale binding reports old served SHA without claiming it ran', async () => {
    const calls = [];
    const readServed = async (...args) => {
        calls.push(args);
        return { allowed:false, observedSha:before, reason:'served-mismatch' };
    };
    for (const expectedSha of ['invalid',before]) {
        assert.equal((await buildManualPreflight({expectedSha,checkoutSha:sha,readServed})).binding.state,'HOLD');
    }
    assert.deepEqual(calls,[]);
    const r = await buildManualPreflight({expectedSha:sha,checkoutSha:sha, readServed});
    assert.deepEqual(r.binding,{state:'HOLD',reason:'served-sha-mismatch',servedSha:before});
    assert.equal(r.executed,0);
});
test('workflow has only manual read-only preflight and no secret, protected job, runtime action or schedule', () => {
    const y = fs.readFileSync(require('node:path').resolve(__dirname,'../../../..',PLANNED_PARENT),'utf8');
    // Triggers: the default-off daily schedule and manual dispatch only (the schedule's gate is pinned in
    // same-run-ordinary-child.test.cjs). Everything below about the preflight job itself is unchanged.
    const header = y.slice(0, y.indexOf('\njobs:\n'));
    assert.deepEqual([...header.matchAll(/^  ([a-z_]+):$/gm)].map(m => m[1]), ['schedule', 'workflow_dispatch']);
    assert.deepEqual([...header.matchAll(/^\s*- cron: '([^']+)'$/gm)].map(m => m[1]), ['0 3 * * *']);
    assert.match(y,/^permissions:\n  contents: read\n/m);
    assert.match(y,/persist-credentials: false/);
    assert.match(y,/github\.ref_protected/);
    assert.match(y,/scheduled-node-parent\.cjs preflight/);
    assert.match(y,/path: nightly-node-preflight\.json/);
    const [preflight, weekly] = y.slice(y.indexOf('\njobs:\n')).split('\n  weekly-billing-single-account:');
    assert.ok(weekly);
    assert.match(weekly,/^    if: \u0024\{\{ false \}\}$/m);
    assert.doesNotMatch(preflight,/^  (schedule|push|pull_request|workflow_call):|secrets\.|permissions: write|\benvironment:|gh workflow run|\b(cron|id-token):/m);
});

test('existing live release verifier reads a disposable no-auth HTTP service, matches exact SHA, then rejects drift', async t => {
    const http = require('node:http');
    const {verifyServedRelease} = await import('../../../../scripts/production-release-policy.mjs');
    let served = sha;
    const seen = [];
    const server = http.createServer((req,res) => {
        seen.push({method:req.method,auth:req.headers.authorization,path:req.url});
        res.setHeader('Content-Type','text/html');
        res.end(`<!doctype html><script>window.__APP_RELEASE__ = "${served}";</script>`);
    });
    await new Promise((resolve,reject) => {server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    t.after(() => new Promise(resolve=>server.close(resolve)));
    const endpoint = `http://127.0.0.1:${server.address().port}/`;
    const readServed = expected => verifyServedRelease(expected, (_originalUrl,options) => fetch(endpoint,options));
    assert.equal((await buildManualPreflight({expectedSha:sha,checkoutSha:sha,readServed})).binding.state,'MATCH');
    served = before;
    const report = await buildManualPreflight({expectedSha:sha,checkoutSha:sha,readServed});
    assert.equal(report.binding.reason,'served-sha-mismatch');
    assert.equal(report.admission,'HOLD');
    assert.deepEqual(seen,Array.from({length:2},()=>({ method:'GET', auth:undefined, path:'/' })));
});
