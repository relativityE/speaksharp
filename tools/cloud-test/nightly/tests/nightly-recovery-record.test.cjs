"use strict";
// The bound recovery record for ONE pinned nightly leg (Sam, 12-13, after J7.a of run 49002004878 launched and ended with
// cleanup not run). A record exists only for a recovery that found exactly one account, deleted it and proved it gone:
// an empty lookup, a HOLD or an unproven readback builds nothing. The writer adds one file beside the untouched claim,
// once, never forced. Offline only: nothing here is wired to a workflow.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const record = require('../nightly-recovery-record.cjs');
// Written for the Dec 12 J7.a target and kept bound to it (frozen); the active target is covered by
// nightly-leg-recovery-target.test.cjs. Each function defaults to the frozen target, never the active one.
const TARGET = require('./historical-dec12-leg-recovery-target.cjs');
const claimIsTarget = (claim, target = TARGET) => record.claimIsTarget(claim, target);
const legAccountDigest = (id, target = TARGET) => record.legAccountDigest(id, target);
const buildRecoveryRecord = (input = {}) => record.buildRecoveryRecord({ target: TARGET, ...input });
const writeRecoveryRecord = (input = {}) => record.writeRecoveryRecord({ target: TARGET, ...input });
const { priorCleanupAdmission, UNREADABLE } = require('../prior-cleanup-gate.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');

const claim = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: TARGET.slot, runId: TARGET.runId, attempt: 1,
    sourceSha: TARGET.sourceSha, servedSha: TARGET.servedSha, policyDigest: 'd'.repeat(64) });
const cleared = Object.freeze({ mode: 'delete', status: 'CLEARED', runId: TARGET.runId, attempt: 1, leg: TARGET.leg, scanned: 40, found: 1,
    deleted: 1, remaining: 0, otherLegs: 0, nearMiss: 0 });
const recovery = Object.freeze({ runId: '49200000001', attempt: 1, sha: 'c'.repeat(40) });
const build = (over = {}) => buildRecoveryRecord({ claim, report: cleared, recovery, ...over });

test('the target is one pinned leg of one run: no selector, and it is a leg the issuer knows', () => {
    assert.deepEqual({ ...TARGET }, { slot: '2026-12-12T03:00:00Z', runId: '49002004878', attempt: 1, leg: 'J7.a',
        sourceSha: '3310f665e7095f63b893414060b7a8f21842646d', servedSha: '3d0680d0edba3153ff3d24445d17c4a492101381',
        accountLabel: 'adverse-mic-denied' });
    assert.ok(Object.isFrozen(TARGET));
    assert.ok(REQUIRED.includes(TARGET.leg));
    // The label is the one the leg's own journey gives its account: `adverse-${variant}` for the leg's suite.
    const [suite] = Object.keys(DISPATCHES.find(d => d.id === TARGET.leg).suites);
    assert.equal(suite, 'adverse-mic-model-mic-denied');
    assert.equal(`adverse-${suite.replace('adverse-mic-model-', '')}`, TARGET.accountLabel);
    const journey = fs.readFileSync(path.join(__dirname, '../../../../tests/live/helpers/rwtAdverseJourney.ts'), 'utf8');
    assert.ok(journey.includes('`adverse-${variant}`'), 'the adverse journey still labels its account adverse-<variant>');
    // No environment variable or input can choose the target, and the audited account's pin is not in source.
    const source = fs.readFileSync(path.join(__dirname, '../nightly-recovery-record.cjs'), 'utf8');
    assert.ok(!/process\.env|argv/.test(source));
    assert.ok(!/[a-f0-9]{64}/.test(source));
});

test('the audited-account digest commits to one id under this run, attempt and leg, and reveals none of them', () => {
    const id = '0f0e0d0c-aaaa-4bbb-8ccc-0123456789ab';   // synthetic
    const expected = createHash('sha256').update(`speaksharp-nightly-leg-account/v1\n49002004878\n1\nJ7.a\n${id}`, 'utf8').digest('hex');
    assert.equal(legAccountDigest(id), expected);
    assert.equal(legAccountDigest(id.toUpperCase()), expected);
    assert.ok(!expected.includes(id.slice(0, 8)));
    // Another id, run, attempt or leg gives another digest.
    const others = [legAccountDigest('0f0e0d0c-aaaa-4bbb-8ccc-0123456789ac'), legAccountDigest(id, { ...TARGET, runId: '49002004879' }),
        legAccountDigest(id, { ...TARGET, attempt: 2 }), legAccountDigest(id, { ...TARGET, leg: 'J7.b' })];
    assert.equal(new Set([expected, ...others]).size, 5);
    // Only a UUID has a digest.
    for (const bad of [null, undefined, 7, '', 'not-a-uuid', id + '0', ' ' + id, id.replace(/-/g, ''), {}]) assert.equal(legAccountDigest(bad), null);
});

test('the claim must be exactly the pinned occurrence', () => {
    assert.equal(claimIsTarget(claim), true);
    for (const wrong of [null, [], 'x', { ...claim, runId: '49002004879' }, { ...claim, attempt: 2 }, { ...claim, attempt: '1' },
        { ...claim, slot: '2026-12-13T03:00:00Z' }, { ...claim, sourceSha: 'a'.repeat(40) }, { ...claim, servedSha: 'b'.repeat(40) },
        { ...claim, schema: 'speaksharp-nightly-cleanup/v1' }]) assert.equal(claimIsTarget(wrong), false);
});

test('a cleared, bound report builds the record the prior-cleanup gate reads', () => {
    const record = build();
    assert.deepEqual(record, { schema: 'speaksharp-nightly-recovery/v1', slot: claim.slot, runId: claim.runId, attempt: 1,
        sourceSha: claim.sourceSha, servedSha: claim.servedSha, leg: 'J7.a', outcome: 'cleared',
        evidence: { found: 1, deleted: 1, remaining: 0 }, recovery: { runId: recovery.runId, attempt: 1, sha: recovery.sha } });
    // With the Dec 12 reconstruction (J7.a unproven, every other leg proven) this record is what admits the next night.
    const legs = Object.fromEntries(REQUIRED.map(id => [id, { mayHaveLaunched: true, cleanup: id === 'J7.a' ? 'unproven' : 'complete' }]));
    const cleanup = { schema: 'speaksharp-nightly-cleanup/v1', slot: claim.slot, runId: claim.runId, attempt: 1,
        sourceSha: claim.sourceSha, servedSha: claim.servedSha, legs };
    const decide = extra => priorCleanupAdmission({ baselineDate: '2026-12-12',
        files: { 'occurrence/2026-12-12.json': claim, 'cleanup/2026-12-12.json': cleanup, ...extra } });
    assert.deepEqual(decide({}), { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-12', leg: 'J7.a' });
    assert.deepEqual(decide({ 'recovery/2026-12-12/J7.a.json': record }), { admitted: true, checked: 1 });
    // Negative controls: the record clears only its own leg, and an unreadable one still blocks.
    assert.equal(decide({ 'recovery/2026-12-12/J7.b.json': record }).admitted, false);
    assert.equal(decide({ 'recovery/2026-12-12/J7.a.json': UNREADABLE }).admitted, false);
});

test('no false clear: an empty lookup, a HOLD, an unproven readback or anything left behind builds nothing', () => {
    for (const report of [
        { ...cleared, status: 'NOTHING_FOUND', found: 0, deleted: 0, remaining: null },   // empty first lookup
        // The status alone refuses, even with clean counts.
        { ...cleared, status: 'DELETED_READBACK_UNPROVEN' }, { ...cleared, status: 'FAILED' }, { ...cleared, status: 'NOTHING_FOUND' },
        { ...cleared, status: undefined },
        { ...cleared, found: 0, deleted: 0 },                                              // "cleared" with nothing found
        { ...cleared, status: 'HOLD_NO_ACK', deleted: 0, remaining: null },
        { ...cleared, status: 'HOLD_INCOMPLETE_LISTING', found: 0, deleted: 0, remaining: null },
        { ...cleared, status: 'DELETED_READBACK_UNPROVEN', remaining: null },              // deleted, readback incomplete
        { ...cleared, remaining: null }, { ...cleared, remaining: 1 }, { ...cleared, status: 'FAILED', remaining: 1 },
        { ...cleared, deleted: 0 }, { ...cleared, found: 2, deleted: 2 }, { ...cleared, found: '1' },
        { ...cleared, runId: '49002004879' }, { ...cleared, attempt: 2 }, { ...cleared, leg: 'J7.b' },
        // Review: only a delete-mode report can clear. A detect-only report, or one without a mode, builds nothing.
        { ...cleared, mode: 'detect' }, { ...cleared, mode: undefined }, { ...cleared, mode: 'DELETE' }, { ...cleared, mode: true },
        Object.fromEntries(Object.entries(cleared).filter(([key]) => key !== 'mode')),
        null, undefined, 'CLEARED',
    ]) assert.equal(build({ report }), null, JSON.stringify(report));
    // The claim and the recovery run are bound too.
    assert.equal(build({ claim: { ...claim, servedSha: 'b'.repeat(40) } }), null);
    assert.equal(build({ recovery: { ...recovery, runId: TARGET.runId } }), null, 'the original run cannot recover itself');
    assert.equal(build({ recovery: { ...recovery, attempt: 2 } }), null);
    assert.equal(build({ recovery: { ...recovery, sha: 'main' } }), null);
    assert.equal(build({ recovery: undefined }), null);
    // Control: the unchanged inputs do build one.
    assert.equal(build().outcome, 'cleared');
});

function stateApi({ treeEntries, claimBytes = claim, readbackSha, calls = [] } = {}) {
    const HEAD = '1'.repeat(40), TREE0 = '2'.repeat(40), TREE1 = '3'.repeat(40), NEW = '4'.repeat(40), CLAIMBLOB = '5'.repeat(40);
    const tree = treeEntries ?? [{ path: 'occurrence/2026-12-12.json', type: 'blob', sha: CLAIMBLOB }];
    let patched = false;
    return { calls, NEW, api: async (method, endpoint, body) => {
        calls.push({ method, endpoint, body });
        if (endpoint.endsWith('/git/ref/heads/nightly-regression-state'))
            return { ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: patched ? (readbackSha ?? NEW) : HEAD } };
        if (endpoint.endsWith(`/git/commits/${HEAD}`)) return { sha: HEAD, tree: { sha: TREE0 } };
        if (endpoint.includes(`/git/trees/${TREE0}`)) return { sha: TREE0, truncated: false, tree };
        if (endpoint.endsWith(`/git/blobs/${CLAIMBLOB}`))
            return { sha: CLAIMBLOB, encoding: 'base64', content: Buffer.from(JSON.stringify(claimBytes)).toString('base64') };
        if (method === 'POST' && endpoint.endsWith('/git/trees')) return { sha: TREE1 };
        if (method === 'POST' && endpoint.endsWith('/git/commits')) return { sha: NEW, tree: { sha: TREE1 }, parents: [{ sha: HEAD }] };
        if (method === 'PATCH') { patched = true; return {}; }
        throw Error(`unexpected ${method} ${endpoint}`);
    } };
}

test('writes one file beside the untouched claim, non-forced, and reads it back', async () => {
    const s = stateApi();
    assert.deepEqual(await writeRecoveryRecord({ claim, record: build(), api: s.api }), { written: true, stateCommit: s.NEW });
    const writes = s.calls.filter(c => c.method !== 'GET');
    assert.deepEqual(writes.map(c => c.method), ['POST', 'POST', 'PATCH']);
    // Exactly one path is added: the claim and every other file keep their blobs through base_tree.
    assert.deepEqual(writes[0].body.tree.map(t => t.path), ['recovery/2026-12-12/J7.a.json']);
    assert.equal(writes[0].body.base_tree, '2'.repeat(40));
    assert.deepEqual(JSON.parse(writes[0].body.tree[0].content), build());
    assert.deepEqual(writes[2].body, { sha: s.NEW, force: false });
});

test('never overwrites, never writes without the exact claim, never writes an unbound or uncleared record', async () => {
    const claimEntry = { path: 'occurrence/2026-12-12.json', type: 'blob', sha: '5'.repeat(40) };
    const exists = stateApi({ treeEntries: [claimEntry, { path: 'recovery/2026-12-12/J7.a.json', type: 'blob', sha: '6'.repeat(40) }] });
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: exists.api })).reason, 'nightly-recovery-record-already-written');
    const noClaim = stateApi({ treeEntries: [] });
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: noClaim.api })).reason, 'nightly-recovery-claim-missing');
    const otherClaim = stateApi({ claimBytes: { ...claim, policyDigest: 'e'.repeat(64) } });
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: otherClaim.api })).reason, 'nightly-recovery-claim-mismatch');
    const truncated = stateApi();
    const cut = async (m, e, b) => { const r = await truncated.api(m, e, b); return e.includes('/git/trees/') ? { ...r, truncated: true } : r; };
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: cut })).reason, 'nightly-state-tree-unverified');
    for (const s of [exists, noClaim, otherClaim, truncated]) assert.ok(s.calls.every(c => c.method === 'GET'), 'nothing was written');
    // Refused before any API call at all.
    const untouched = stateApi();
    for (const [c, r] of [[claim, null], [claim, { ...build(), leg: 'J7.b' }], [claim, { ...build(), outcome: 'held' }],
        [claim, { ...build(), runId: '101' }], [claim, { ...build(), servedSha: 'b'.repeat(40) }],
        [{ ...claim, runId: '101' }, build()], [null, build()]]) {
        assert.deepEqual(await writeRecoveryRecord({ claim: c, record: r, api: untouched.api }),
            { written: false, reason: 'nightly-recovery-record-unbound' });
    }
    assert.equal(untouched.calls.length, 0);
    assert.equal((await writeRecoveryRecord({ claim, record: build() })).reason, 'nightly-recovery-record-unbound');
});

test('a failure before the ref update is a refusal; after it the write is unconfirmed and never retried', async () => {
    assert.deepEqual(await writeRecoveryRecord({ claim, record: build(), api: async () => { throw Error('down'); } }),
        { written: false, reason: 'nightly-recovery-record-not-confirmed' });
    const raced = stateApi({ readbackSha: '9'.repeat(40) });
    assert.deepEqual(await writeRecoveryRecord({ claim, record: build(), api: raced.api }),
        { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' });
    const s = stateApi();
    let patched = false;
    const throwsAfterPatch = async (method, endpoint, body) => {
        if (method === 'PATCH') { patched = true; await s.api(method, endpoint, body); throw Error('lost response'); }
        if (patched) throw Error('readback lost');
        return s.api(method, endpoint, body);
    };
    assert.deepEqual(await writeRecoveryRecord({ claim, record: build(), api: throwsAfterPatch }),
        { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' });
    assert.equal(s.calls.filter(c => c.method === 'PATCH').length, 1);
});

test('wired only through the protected rc-gates state writer: no other workflow or script runs a recovery writer', () => {
    const root = path.join(__dirname, '../../../..');
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const wired = [...walk(path.join(root, '.github/workflows')), ...walk(path.join(root, 'tools/cloud-test/nightly')).filter(f => !f.includes(`${path.sep}tests${path.sep}`))]
        // #2225: the converge writer and its entry point compose this file; only rc-gates names the entry point.
        .filter(f => !f.endsWith('nightly-recovery-record.cjs') && !f.endsWith('nightly-recovery-record.d.cts') &&
            !f.endsWith('nightly-recovery-converge.cjs') && !f.endsWith('nightly-recovery-converge-cli.cjs'))
        .filter(f => /writeRecoveryRecord|nightly-recovery-record|convergeRecoveryState|nightly-recovery-converge/.test(fs.readFileSync(f, 'utf8')));
    // The canary's sparse tooling checkout lists nightly-recovery-record.cjs as a file to check out (runOwnedCleanup.ts imports
    // the J1 recovery target), and names nothing else of it: that is a path, never a writer.
    const canary = path.join(root, '.github/workflows/canary.yml');
    const canaryMentions = fs.readFileSync(canary, 'utf8').split('\n').filter(l => /writeRecoveryRecord|nightly-recovery-record|convergeRecoveryState|nightly-recovery-converge/.test(l));
    assert.deepEqual(canaryMentions, ['            tools/cloud-test/nightly/nightly-recovery-record.cjs']);
    const sparse = fs.readFileSync(canary, 'utf8');
    const listAt = sparse.indexOf('          sparse-checkout: |\n');
    assert.ok(listAt > -1 && sparse.indexOf(canaryMentions[0], listAt) < sparse.indexOf('          sparse-checkout-cone-mode: false', listAt), 'inside the sparse-checkout list');
    assert.deepEqual(wired.filter(f => f !== canary).map(f => path.relative(root, f)), ['.github/workflows/rc-gates.yml']);
    const rc = fs.readFileSync(path.join(root, '.github/workflows/rc-gates.yml'), 'utf8');
    // The legacy single-record writer and the converge module are never named by a workflow: only the reviewed entry point.
    assert.doesNotMatch(rc, /writeRecoveryRecord|convergeRecoveryState|nightly-recovery-record|nightly-recovery-converge\.cjs/);
    assert.deepEqual(rc.match(/node tools\/cloud-test\/nightly\/nightly-recovery-converge-cli\.cjs[^\n]*/g), [
        'node tools/cloud-test/nightly/nightly-recovery-converge-cli.cjs publish "$NIGHTLY_RECOVERY_REPORT_FILE"',
        'node tools/cloud-test/nightly/nightly-recovery-converge-cli.cjs',
    ]);
});

test('Sam #2225: the state writer is its own job, the only write in rc-gates, with no database credential or secret', () => {
    const root = path.join(__dirname, '../../../..');
    const rc = fs.readFileSync(path.join(root, '.github/workflows/rc-gates.yml'), 'utf8');
    const jobs = rc.slice(rc.indexOf('\njobs:\n')).split(/\n(?=  [a-z0-9-]+:\n)/).slice(1);
    const named = (n) => jobs.filter(j => j.startsWith(`  ${n}:\n`));
    const [writer] = named('nightly-recovery-state-writer');
    assert.ok(writer, 'the writer job exists');
    // The only contents: write in the workflow, and the workflow default stays read.
    assert.equal(rc.match(/contents:\s*write/g).length, 1);
    assert.match(rc, /\npermissions:\n {2}contents: read\n/);
    assert.match(writer, /\n {4}permissions:\n {6}contents: write\n {4}steps:/);
    // No database credential, environment, secret or other credential-bearing input reaches it.
    for (const banned of [/secrets\./, /SUPABASE/, /SERVICE_ROLE/, /NIGHTLY_LEG_ACCOUNT_DIGEST/, /trusted-main-credentials/])
        assert.doesNotMatch(writer, banned, String(banned));
    // Sam, 12-16: only the existing nightly-parent-admission environment, for the two baseline variables; no other vars.
    assert.deepEqual(writer.match(/^ {4}environment: .*$/gm), ['    environment: nightly-parent-admission']);
    assert.deepEqual([...writer.matchAll(/\bvars\.([A-Z_]+)/g)].map(m => m[1]).sort(), ['NIGHTLY_CLEANUP_BASELINE_COMMIT', 'NIGHTLY_CLEANUP_BASELINE_DATE']);
    assert.match(writer, /persist-credentials: false/);
    assert.match(writer, /GH_TOKEN: \$\{\{ github\.token \}\}/);
    // It runs only after this run's successful gate-3 producer, mirrors its authority, and takes the report as job data.
    assert.match(writer, /\n {4}needs: gate-3-dast\n/);
    for (const cond of ["needs.gate-3-dast.result == 'success'", "github.event.inputs.diagnostic_dast_spec == 'tests/live/nightly-leg-recovery.live.spec.ts'",
        "github.ref == 'refs/heads/main'", "github.run_attempt == '1'",
        "github.event.inputs.rwt_writes_ack == format('RWT-INTERRUPTED-RUN-RECOVERY-DELETE@{0}', github.sha)"])
        assert.ok(writer.split('\n').find(l => l.trimStart().startsWith('if:')).includes(cond), cond);
    assert.match(writer, /NIGHTLY_RECOVERY_REPORT: \$\{\{ needs\.gate-3-dast\.outputs\.recovery_report \}\}/);
    assert.match(writer, /NIGHTLY_CLEANUP_BASELINE_COMMIT: \$\{\{ vars\.NIGHTLY_CLEANUP_BASELINE_COMMIT \}\}/);
    // The producer stays read-only: gate 3 gets no write, and its hand-off step is credential-free.
    const [gate3] = named('gate-3-dast');
    assert.doesNotMatch(gate3, /contents:\s*write/);
    const publish = gate3.slice(gate3.indexOf('- name: Publish nightly leg recovery report'));
    const step = publish.slice(0, publish.indexOf('\n      - ', 10));
    assert.doesNotMatch(step, /secrets\.|SUPABASE|GH_TOKEN/);
    assert.match(step, /leg_recovery_spec == 'true'/);
});

test('a manual run\'s recovery is written beside its own run-keyed claim, never onto the date record of another run', async () => {
    const date = claim.slot.slice(0, 10);
    // The run is manual: its key comes from the target, not from whichever claim file the tree happens to hold.
    const manual = Object.freeze({ ...TARGET, manual: true });
    // The date key holds another run's claim; its blob is never read because the target names this run's own key.
    const s = stateApi({ treeEntries: [{ path: `occurrence/${date}.json`, type: 'blob', sha: '6'.repeat(40) },
        { path: `occurrence/${date}-run-${claim.runId}.json`, type: 'blob', sha: '5'.repeat(40) }] });
    assert.deepEqual(await writeRecoveryRecord({ claim, record: build(), api: s.api, target: manual }), { written: true, stateCommit: s.NEW });
    assert.deepEqual(s.calls.filter(c => c.method === 'POST')[0].body.tree.map(t => t.path), [`recovery/${date}-run-${claim.runId}/J7.a.json`]);
    // Another run's run-keyed claim is not this claim.
    const other = stateApi({ treeEntries: [{ path: `occurrence/${date}-run-1.json`, type: 'blob', sha: '5'.repeat(40) }] });
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: other.api, target: manual })).reason, 'nightly-recovery-claim-missing');
    // Only the date key holds a claim: a manual target never falls back to it.
    const dateOnly = stateApi({ treeEntries: [{ path: `occurrence/${date}.json`, type: 'blob', sha: '5'.repeat(40) }] });
    assert.equal((await writeRecoveryRecord({ claim, record: build(), api: dateOnly.api, target: manual })).reason, 'nightly-recovery-claim-missing');
    assert.equal(dateOnly.calls.some(c => c.method !== 'GET'), false);
});
