// Run offline: node --test tests/release/coaching-only.test.mjs
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { URL } from 'node:url';

const { Response } = globalThis;

const target = { slug: 'get-ai-suggestions', version: 12, status: 'ACTIVE', updated_at: 100 };
const other = { slug: 'stripe-webhook', version: 3, status: 'ACTIVE', updated_at: 100 };
const advanced = { ...target, version: 13, updated_at: 200 };
function compare(after, outcome = 'success', before = [target, other]) {
    const tmp = mkdtempSync(join(tmpdir(), 'coaching-test-'));
    try {
        writeFileSync(join(tmp, 'before'), JSON.stringify(before));
        writeFileSync(join(tmp, 'after'), JSON.stringify(after));
        const result = spawnSync('jq', ['-n', '--arg', 'outcome', outcome, '--slurpfile', 'before', join(tmp, 'before'),
            '--slurpfile', 'after', join(tmp, 'after'), '-f', 'scripts/coaching-only-reconcile.jq'], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
}

test('only an existing ACTIVE target that advances can qualify', () => {
    assert.equal(compare([advanced, other]).qualified, true);
    for (const after of [[target, other], [other], [{ ...advanced, status: 'INACTIVE' }, other]]) {
        assert.equal(compare(after).qualified, false);
    }
    assert.equal(compare([advanced, other], 'success', [other]).qualified, false);
    assert.equal(compare([advanced, other], 'success', [{ ...target, status: 'INACTIVE' }, other]).qualified, false);
});

test('an unrelated change, addition or removal refuses qualification', () => {
    for (const after of [[advanced, { ...other, version: 4 }], [advanced, { ...other, updated_at: 101 }],
        [advanced], [advanced, other, { ...other, slug: 'unexpected' }]]) {
        const result = compare(after);
        assert.equal(result.qualified, false);
        assert.equal(result.othersUnchanged, false);
        assert.equal(result.changedOthers.length, 1);
    }
});

test('a failed attempt is reconciled but never qualifies even if the target advanced', () => {
    const partial = compare([advanced, other], 'failure');
    assert.equal(partial.qualified, false);
    assert.equal(partial.publishedAdvanced, true);
    assert.equal(partial.othersUnchanged, true);
    assert.equal(compare([advanced, { ...other, version: 4 }], 'failure').othersUnchanged, false);
});

test('workflow has one literal target, separate drain authorization, exact main and test-first ordering', () => {
    const workflow = readFileSync('.github/workflows/production-release.yml', 'utf8');
    assert.match(workflow, /github.event_name == 'workflow_dispatch' && github.ref == 'refs\/heads\/main'/);
    const job = workflow.split('\n  release-coaching-only:\n')[1]?.split(/\n {2}[a-z][\w-]+:\n/)[0];
    assert.ok(job);
    assert.match(job, /inputs.operation == 'coaching-only'/);
    assert.match(job, /inputs.authorize_coaching_drain_invalidation == true/);
    assert.match(job, /needs: \[verify-coaching-readiness-release-gate\]/);
    assert.match(job, /environment: production-db/);
    assert.match(job, /supabase functions deploy get-ai-suggestions --project-ref "\$SUPABASE_PROJECT_ID" --no-verify-jwt --use-api/);
    assert.equal([...job.matchAll(/supabase functions deploy /g)].length, 1);
    assert.doesNotMatch(job, /uses: .*deploy-supabase-migrations|supabase (?:db (?:push|reset)|migration|secrets|link)\b/);
    const preflight = job.indexOf('REQUIRE_COACHING_CHECKS=1 node scripts/t2-migration-postflight.mjs verify edge-release');
    const drain = job.indexOf('node scripts/account-closure-invalidate.mjs');
    const deploy = job.indexOf('supabase functions deploy');
    assert.ok(preflight > -1 && preflight < drain && drain < deploy);
    assert.ok(job.slice(preflight, drain).includes('production-release-policy.mjs authorize'));
    assert.ok(job.slice(drain, deploy).includes('production-release-policy.mjs authorize'));
    assert.match(job, /steps.deploy_coaching.outcome == 'success' \|\| steps.deploy_coaching.outcome == 'failure'/);
    assert.match(job, /coaching-edge-release-receipt-/);
});

test('shared exact-main policy blocks a branch ref or mismatched SHA before any API call', async () => {
    const { authorizeProductionRelease } = await import('../../scripts/production-release-policy.mjs');
    const intent = { deployProduction: true, eventName: 'workflow_dispatch', repository: 'relativityE/speaksharp',
        expectedSha: 'a'.repeat(40), resolvedSha: 'a'.repeat(40) };
    let calls = 0;
    const read = async () => { calls++; throw new Error('unexpected GitHub API call'); };
    for (const bad of [{ ref: 'refs/heads/feature' }, { ref: 'refs/tags/main' },
        { ref: 'refs/heads/main', resolvedSha: 'b'.repeat(40) }, { ref: 'refs/heads/main', eventName: 'push' }]) {
        assert.deepEqual(await authorizeProductionRelease({ ...intent, ...bad }, read), { allowed: false, state: 'HOLD' });
    }
    assert.equal(calls, 0);
});

test('real shell confirmation refuses a wrong operation, missing drain authorization or wrong exact SHA', () => {
    const workflow = readFileSync('.github/workflows/production-release.yml', 'utf8');
    const block = workflow.match(/ {10}set -euo pipefail\n {10}case "\$OPERATION"[\s\S]*?^ {10}fi$/m)?.[0];
    assert.ok(block);
    const sha = 'a'.repeat(40);
    const env = { ...process.env, OPERATION: 'coaching-only', EXPECTED_HEAD_SHA: sha,
        CONFIRM: 'RELEASE coaching-only AT ' + sha, AUTHORIZE_COACHING_DRAIN: 'true' };
    assert.equal(spawnSync('bash', ['-c', block], { env }).status, 0);
    for (const bad of [{ OPERATION: 'migrations' }, { OPERATION: 'get-ai-suggestions' }, { OPERATION: 'edge-functions' },
        { AUTHORIZE_COACHING_DRAIN: 'false' }, { EXPECTED_HEAD_SHA: 'b'.repeat(40) }, { CONFIRM: '' }]) {
        assert.notEqual(spawnSync('bash', ['-c', block], { env: { ...env, ...bad } }).status, 0);
    }
});

test('digest is over actual bundle bytes, bracketed by matching live identity', async () => {
    const { buildReceipt } = await import('../../scripts/coaching-edge-release-receipt.mjs');
    const { createHash } = await import('node:crypto');
    const data = Buffer.from('ESZIP2.3synthetic-source');
    const row = { ...advanced, id: 'test-deployment-1', verify_jwt: false };
    const paths = [];
    const token = 'synthetic-token';
    const receipt = await buildReceipt({ projectRef: 'x'.repeat(20), token, sourceSha: 'a'.repeat(40), sourceTree: 'b'.repeat(40),
        reconciliation: compare([advanced, other]), runId: '100', runAttempt: '1' }, async (url, init) => {
        assert.equal(init.method, 'GET');
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers.Authorization, 'Bearer ' + token);
        const path = new URL(url).pathname;
        paths.push(path);
        assert.equal(init.headers.Accept, path.endsWith('/body') ? '*/*' : 'application/json');
        return path.endsWith('/body') ? new Response(data) : Response.json(row);
    });
    const path = '/v1/projects/' + 'x'.repeat(20) + '/functions/get-ai-suggestions';
    assert.deepEqual(paths, [path, path + '/body', path]);
    assert.equal(receipt.bundleSha256, createHash('sha256').update(data).digest('hex'));
    assert.equal(receipt.deployment.id, row.id);
    assert.equal(receipt.sourceSha, 'a'.repeat(40));
    assert.equal(receipt.runtimePromptBehaviorVerified, false);
    assert.doesNotMatch(JSON.stringify(receipt), /synthetic-token|synthetic-source/);
});

test('wrong deployment identity, bad bundle and unsuccessfully reconciled attempts cannot produce receipts', async () => {
    const { buildReceipt } = await import('../../scripts/coaching-edge-release-receipt.mjs');
    const input = { projectRef: 'x'.repeat(20), token: 'synthetic-token', sourceSha: 'a'.repeat(40),
        sourceTree: 'b'.repeat(40), reconciliation: compare([advanced, other]), runId: '100', runAttempt: '1' };
    const row = { ...advanced, id: 'test-deployment-1', verify_jwt: false };
    const data = Buffer.from('ESZIP_V2synthetic-source');
    for (const bad of [Response.json({ ...row, version: row.version + 1 }), Response.json({ ...row, verify_jwt: true }),
        Response.json({ ...row, slug: 'stripe-webhook' })]) {
        await assert.rejects(buildReceipt(input, async () => bad), /identity/);
    }
    await assert.rejects(buildReceipt(input, async url => url.endsWith('/body') ? Response.json({}) : Response.json(row)), /raw ESZIP/);
    let reads = 0;
    await assert.rejects(buildReceipt(input, async url => url.endsWith('/body') ? new Response(data)
        : Response.json({ ...row, id: ++reads === 1 ? row.id : 'test-deployment-2' })), /changed during/);
    const oversize = new Uint8Array(21 * 1024 * 1024);
    await assert.rejects(buildReceipt(input, async url => url.endsWith('/body') ? new Response(oversize)
        : Response.json(row)), /size limit/);
    const failed = compare([advanced, other], 'failure');
    await assert.rejects(buildReceipt({ ...input, reconciliation: failed }, async () => { throw new Error('network not allowed'); }),
        /reconciled target advance/);
});
