"use strict";
// The durable cleanup record the next night's pre-claim gate reads. Every issuer leg is recorded as {mayHaveLaunched,
// cleanup}. A leg clears only through #2178's strict legProof on the underlying disposition bytes, never through a
// report-level cleanupVerified flag or executed:false (Sam, 12-13; J7.a in run 49002004878).
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');

const SRC = 'a'.repeat(40);
const SERVED = 'b'.repeat(40);
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-12T03:00:00Z', runId: '100', attempt: 1,
    sourceSha: SRC, servedSha: SERVED, policyDigest: 'c'.repeat(64) };
const binding = { runId: '100', attempt: 1, orchestrationSha: SRC, servedSha: SERVED };
const bytes = (o) => Buffer.from(JSON.stringify(o));
const trialOk = { admitted: true, executed: true, binding, rows: {}, cleanupVerified: true };
// One job per leg, every one with a verified trial-kind disposition, as the baseline every test perturbs.
const allClean = () => REQUIRED.map(id => ({ legs: [id], admitted: true, kind: 'trial', binding, jobResult: 'success',
    testStep: 'success', bytes: bytes(trialOk) }));
const withJob = (id, over) => allClean().map(j => (j.legs[0] === id ? { ...j, ...over } : j));
const legOf = (rec, id) => rec.legs[id];
// The writer table's run order, so a fixture can mark legs before and after a failing one.
const WRITER_ORDER = require('../nightly-cleanup-writer-cli.cjs').WRITER_JOBS.flatMap(j => j.legs);

test('every leg proven by its own strict disposition: complete, and the next night is admitted', () => {
    const rec = buildCleanupRecord({ claim, jobs: allClean() });
    assert.equal(rec.schema, 'speaksharp-nightly-cleanup/v1');
    assert.deepEqual(Object.keys(rec.legs).sort(), [...REQUIRED].sort());
    assert.ok(Object.values(rec.legs).every(l => l.mayHaveLaunched && l.cleanup === 'complete'));
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-10',
        files: { 'occurrence/2026-12-12.json': claim, 'cleanup/2026-12-12.json': rec } }), { admitted: true, checked: 1 });
});

test('J7.a as in 49002004878: admitted, executed:false, cleanup not run → may have launched, unproven, next night refused', () => {
    const rec = buildCleanupRecord({ claim, jobs: withJob('J7.a', { testStep: 'failure',
        bytes: bytes({ ...trialOk, executed: false, cleanupVerified: false }) }) });
    assert.deepEqual(legOf(rec, 'J7.a'), { mayHaveLaunched: true, cleanup: 'unproven' });
    const gate = priorCleanupAdmission({ baselineDate: '2026-12-10',
        files: { 'occurrence/2026-12-12.json': claim, 'cleanup/2026-12-12.json': rec } });
    assert.deepEqual(gate, { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-12', leg: 'J7.a' });
});

test('a partial receipt with cleanupVerified:true is still unproven: the flag alone is never trusted', () => {
    const rec = buildCleanupRecord({ claim, jobs: withJob('J7.a', { bytes: bytes({ ...trialOk, executed: false }) }) });
    assert.equal(legOf(rec, 'J7.a').cleanup, 'unproven');
    const unbound = buildCleanupRecord({ claim, jobs: withJob('J7.a', { bytes: bytes({ ...trialOk,
        binding: { ...binding, runId: '101' } }) }) });
    assert.equal(legOf(unbound, 'J7.a').cleanup, 'unproven');
});

test('a bound, executed disposition whose own cleanup is unverified stays unproven', () => {
    const rec = buildCleanupRecord({ claim, jobs: withJob('J7.a', { bytes: bytes({ ...trialOk, cleanupVerified: false }) }) });
    assert.deepEqual(legOf(rec, 'J7.a'), { mayHaveLaunched: true, cleanup: 'unproven' });
});

test('the credentialed step never started: trusted pre-action no-effects proof', () => {
    const rec = buildCleanupRecord({ claim, jobs: withJob('J7.a', { testStep: 'skipped', bytes: null }) });
    assert.deepEqual(legOf(rec, 'J7.a'), { mayHaveLaunched: true, cleanup: 'no-effects' });
});

test('a positively refused leg did not launch; refusal needs a record, a missing job stays unproven', () => {
    const refused = buildCleanupRecord({ claim, jobs: withJob('J7.a', { admitted: false, kind: undefined, bytes: null }) });
    assert.deepEqual(legOf(refused, 'J7.a'), { mayHaveLaunched: false, cleanup: 'no-effects' });
    const missing = buildCleanupRecord({ claim, jobs: allClean().filter(j => j.legs[0] !== 'J7.a') });
    assert.deepEqual(legOf(missing, 'J7.a'), { mayHaveLaunched: true, cleanup: 'unproven' });
});

test('duplicate, foreign, cancelled or mismatched inputs stay unproven', () => {
    const dup = buildCleanupRecord({ claim, jobs: [...allClean(), allClean().find(j => j.legs[0] === 'J7.a')] });
    assert.equal(legOf(dup, 'J7.a').cleanup, 'unproven');
    const cancelled = buildCleanupRecord({ claim, jobs: withJob('J7.a', { testStep: 'cancelled' }) });
    assert.equal(legOf(cancelled, 'J7.a').cleanup, 'unproven');
    const otherBuild = buildCleanupRecord({ claim, jobs: withJob('J7.a', { binding: { ...binding, servedSha: 'e'.repeat(40) },
        bytes: bytes({ ...trialOk, binding: { ...binding, servedSha: 'e'.repeat(40) } }) }) });
    assert.equal(legOf(otherBuild, 'J7.a').cleanup, 'unproven');
    const foreign = buildCleanupRecord({ claim, jobs: [...allClean(), { legs: ['J10'], admitted: true, kind: 'trial', binding,
        jobResult: 'success', testStep: 'success', bytes: bytes(trialOk) }] });
    assert.equal(foreign, null);
    const unknownKind = buildCleanupRecord({ claim, jobs: withJob('J7.a', { kind: 'mystery' }) });
    assert.equal(legOf(unknownKind, 'J7.a').cleanup, 'unproven');
});

test('GitHub skipped the whole job (the chain stopped earlier): no-effects, only with no contradictory evidence', () => {
    const skipped = { jobResult: 'skipped', testStep: '', bytes: null };
    assert.deepEqual(legOf(buildCleanupRecord({ claim, jobs: withJob('J9.a', skipped) }), 'J9.a'),
        { mayHaveLaunched: true, cleanup: 'no-effects' });
    // A skipped job that still left a receipt or a step outcome is conflicting evidence.
    for (const conflict of [{ ...skipped, bytes: bytes(trialOk) }, { ...skipped, testStep: 'success' },
        { ...skipped, testStep: 'skipped' }])
        assert.equal(legOf(buildCleanupRecord({ claim, jobs: withJob('J9.a', conflict) }), 'J9.a').cleanup, 'unproven');
});

test('a blank, cancelled, failed-to-report or unknown job result stays unproven, even with a clean receipt', () => {
    for (const jobResult of ['', undefined, 'cancelled', 'neutral', 'SKIPPED'])
        assert.equal(legOf(buildCleanupRecord({ claim, jobs: withJob('J9.a', { jobResult }) }), 'J9.a').cleanup, 'unproven',
            String(jobResult));
    // A failed job is still judged by its own receipt: a failing assertion with proven cleanup is complete.
    assert.equal(legOf(buildCleanupRecord({ claim, jobs: withJob('J9.a', { jobResult: 'failure', testStep: 'failure' }) }),
        'J9.a').cleanup, 'complete');
});

test('an invalid claim builds no record at all', () => {
    for (const bad of [null, { ...claim, runId: 'x' }, { ...claim, attempt: 2 }, { ...claim, sourceSha: 'z' }])
        assert.equal(buildCleanupRecord({ claim: bad, jobs: allClean() }), null);
    assert.equal(buildCleanupRecord({ claim, jobs: 'nope' }), null);
});

// ---- writeCleanupRecord: one immutable record beside its own claim, never forced, read back ----
const { writeCleanupRecord } = require('../nightly-cleanup-record.cjs');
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
const record = () => buildCleanupRecord({ claim, jobs: allClean() });

test('writes the record once beside its exact claim, non-forced, and reads it back', async () => {
    const s = stateApi();
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: s.api }), { written: true, stateCommit: s.NEW });
    const writes = s.calls.filter(c => c.method !== 'GET');
    assert.deepEqual(writes.map(c => c.method), ['POST', 'POST', 'PATCH']);
    assert.deepEqual(writes[0].body.tree.map(t => t.path), ['cleanup/2026-12-12.json']);
    assert.deepEqual(writes[2].body, { sha: s.NEW, force: false });
});

test('never overwrites, never writes without its exact claim, never writes an unbound record', async () => {
    const exists = stateApi({ treeEntries: [{ path: 'occurrence/2026-12-12.json', type: 'blob', sha: '5'.repeat(40) },
        { path: 'cleanup/2026-12-12.json', type: 'blob', sha: '6'.repeat(40) }] });
    assert.equal((await writeCleanupRecord({ claim, record: record(), api: exists.api })).reason, 'nightly-cleanup-record-already-written');
    const noClaim = stateApi({ treeEntries: [] });
    assert.equal((await writeCleanupRecord({ claim, record: record(), api: noClaim.api })).reason, 'nightly-cleanup-claim-missing');
    const otherClaim = stateApi({ claimBytes: { ...claim, runId: '101' } });
    assert.equal((await writeCleanupRecord({ claim, record: record(), api: otherClaim.api })).reason, 'nightly-cleanup-claim-mismatch');
    const unbound = stateApi();
    assert.equal((await writeCleanupRecord({ claim, record: { ...record(), runId: '101' }, api: unbound.api })).reason,
        'nightly-cleanup-record-unbound');
    for (const s of [exists, noClaim, otherClaim, unbound]) assert.ok(s.calls.every(c => c.method === 'GET'));
});

test('a readback that does not show the new commit, or any API failure, is not confirmed', async () => {
    assert.equal((await writeCleanupRecord({ claim, record: record(), api: async () => { throw Error('down'); } })).reason,
        'nightly-cleanup-record-not-confirmed');
});

test('ref updated but readback failed or threw: reported as write unconfirmed, not nothing written, and not retried', async () => {
    const raced = stateApi({ readbackSha: '9'.repeat(40) });
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: raced.api }),
        { written: 'unconfirmed', reason: 'nightly-cleanup-write-unconfirmed' });
    const s = stateApi();
    let patched = false;
    const throwsAfterPatch = async (method, endpoint, body) => {
        if (method === 'PATCH') { patched = true; await s.api(method, endpoint, body); throw Error('lost response'); }
        if (patched) throw Error('readback lost');
        return s.api(method, endpoint, body);
    };
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: throwsAfterPatch }),
        { written: 'unconfirmed', reason: 'nightly-cleanup-write-unconfirmed' });
    assert.equal(s.calls.filter(c => c.method === 'PATCH').length, 1);
    // Before the ref update, a failure is still a plain refusal: nothing was written.
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: async () => { throw Error('down'); } }),
        { written: false, reason: 'nightly-cleanup-record-not-confirmed' });
});

// ---- First-run fixture (Sam, 12-13): Dec 12 has the original 49002004878 claim and no cleanup record ----
test('first run after 49002004878: recovery alone never clears; one write-once reconstruction plus bound J7.a recovery admits', async () => {
    const dec12 = { ...claim, runId: '49002004878' };
    const files = (extra) => ({ 'occurrence/2026-12-12.json': dec12, ...extra });
    const decide = (f) => priorCleanupAdmission({ baselineDate: '2026-12-12', files: f });
    const recovery = { schema: 'speaksharp-nightly-recovery/v1', slot: dec12.slot, runId: dec12.runId, attempt: 1, leg: 'J7.a',
        sourceSha: dec12.sourceSha, servedSha: dec12.servedSha, outcome: 'cleared' };
    // 1. J7.a recovery alone: the record for every other leg is missing, so the run stays blocked.
    assert.deepEqual(decide(files({ 'recovery/2026-12-12/J7.a.json': recovery })),
        { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: '2026-12-12' });
    // 2. Reconstruct all required jobs once. J7.a admitted, not executed, cleanup not run: unproven. The legs after it
    //    were skipped by GitHub (no-effects); the legs before it proved their own cleanup.
    const order = WRITER_ORDER;
    const at = order.indexOf('J7.a');
    const decBinding = { ...binding, runId: dec12.runId };
    const decOk = { ...trialOk, binding: decBinding };
    const jobs = allClean().map(j => ({ ...j, binding: decBinding, bytes: bytes(decOk) })).map(j => {
        const i = order.indexOf(j.legs[0]);
        if (i === at) return { ...j, jobResult: 'failure', testStep: 'failure', bytes: bytes({ ...decOk, executed: false, cleanupVerified: false }) };
        if (i > at) return { ...j, jobResult: 'skipped', testStep: '', bytes: null };
        return j;
    });
    const rebuilt = buildCleanupRecord({ claim: dec12, jobs });
    assert.deepEqual(rebuilt.legs['J7.a'], { mayHaveLaunched: true, cleanup: 'unproven' });
    // The reconstruction is written once, beside the unchanged original claim; a second write is refused.
    const s = stateApi({ claimBytes: dec12 });
    assert.equal((await writeCleanupRecord({ claim: dec12, record: rebuilt, api: s.api })).written, true);
    const changed = s.calls.filter(c => c.method === 'POST' && c.endpoint.endsWith('/git/trees')).flatMap(c => c.body.tree.map(t => t.path));
    assert.deepEqual(changed, ['cleanup/2026-12-12.json']);
    const again = stateApi({ claimBytes: dec12, treeEntries: [
        { path: 'occurrence/2026-12-12.json', type: 'blob', sha: '5'.repeat(40) },
        { path: 'cleanup/2026-12-12.json', type: 'blob', sha: '6'.repeat(40) }] });
    assert.equal((await writeCleanupRecord({ claim: dec12, record: rebuilt, api: again.api })).reason,
        'nightly-cleanup-record-already-written');
    // 3. Reconstruction without the recovery: still blocked on J7.a.
    assert.deepEqual(decide(files({ 'cleanup/2026-12-12.json': rebuilt })),
        { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-12', leg: 'J7.a' });
    // 4. Reconstruction plus the bound J7.a recovery: admitted.
    assert.deepEqual(decide(files({ 'cleanup/2026-12-12.json': rebuilt, 'recovery/2026-12-12/J7.a.json': recovery })),
        { admitted: true, checked: 1 });
    // 5. Missing evidence still blocks: one more unproven leg in the reconstruction, or a reconstruction short a leg.
    const alsoJ6 = { ...rebuilt, legs: { ...rebuilt.legs, J6: { mayHaveLaunched: true, cleanup: 'unproven' } } };
    assert.equal(decide(files({ 'cleanup/2026-12-12.json': alsoJ6, 'recovery/2026-12-12/J7.a.json': recovery })).leg, 'J6');
    const shortLeg = { ...rebuilt, legs: Object.fromEntries(Object.entries(rebuilt.legs).filter(([id]) => id !== 'J9.a')) };
    assert.equal(decide(files({ 'cleanup/2026-12-12.json': shortLeg, 'recovery/2026-12-12/J7.a.json': recovery })).admitted, false);
});

test('a manual run writes its cleanup beside its own run-keyed claim, never onto the date record of another run', async () => {
    const CLAIMBLOB = '5'.repeat(40), date = claim.slot.slice(0, 10);
    const own = `occurrence/${date}-run-${claim.runId}.json`;
    // The date key holds a different run's claim (the scheduled night): the writer must pick this run's own key.
    const s = stateApi({ treeEntries: [{ path: `occurrence/${date}.json`, type: 'blob', sha: '6'.repeat(40) },
        { path: own, type: 'blob', sha: CLAIMBLOB }] });
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: s.api }), { written: true, stateCommit: s.NEW });
    assert.deepEqual(s.calls.filter(c => c.method === 'POST')[0].body.tree.map(t => t.path), [`cleanup/${date}-run-${claim.runId}.json`]);
    // An existing cleanup under this run's key is never overwritten.
    const again = stateApi({ treeEntries: [{ path: own, type: 'blob', sha: CLAIMBLOB },
        { path: `cleanup/${date}-run-${claim.runId}.json`, type: 'blob', sha: '7'.repeat(40) }] });
    assert.deepEqual(await writeCleanupRecord({ claim, record: record(), api: again.api }),
        { written: false, reason: 'nightly-cleanup-record-already-written' });
});

test('G8: a bound coaching refusal before launch is recorded no-effects, so it never blocks the next night', () => {
    const early = { admitted: false, executed: false, qualification: 'nightly-only', reason: 'coaching-run-grant-unverified',
        refusedBeforeLaunch: true, binding };
    const rec = buildCleanupRecord({ claim, jobs: withJob('J3.a', { kind: 'coaching', binding: { ...binding, dispatchId: 'J3.a' },
        jobResult: 'failure', testStep: 'failure', bytes: bytes(early) }) });
    assert.deepEqual(legOf(rec, 'J3.a'), { mayHaveLaunched: true, cleanup: 'no-effects' });
    // Without the marker the same refusal stays unproven.
    const bare = buildCleanupRecord({ claim, jobs: withJob('J3.a', { kind: 'coaching', binding: { ...binding, dispatchId: 'J3.a' },
        jobResult: 'failure', testStep: 'failure', bytes: bytes({ ...early, refusedBeforeLaunch: undefined }) }) });
    assert.deepEqual(legOf(bare, 'J3.a'), { mayHaveLaunched: true, cleanup: 'unproven' });
});

test('one deletion leg planned alone: its own receipt records it; a receipt for another choice of legs proves nothing', () => {
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { WRITER_JOBS } = require('../nightly-cleanup-writer-cli.cjs');
    const planOf = (...ids) => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SRC,
        input: { request: { mode: 'custom', ids }, authorized: ids, runId: '100', attempt: 1 } }).plan;
    const receipt = (over) => bytes({ schema: 'account-deletion-combined/v1', release: SRC, stackRun: 'billing-local-stack-100-1',
        stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED', ...over });
    const jobs = (own) => WRITER_JOBS.map(({ job, kind, legs }) => (job === 'sandbox-deletion'
        ? { legs, admitted: true, kind, binding: { runId: '100', attempt: 1, orchestrationSha: SRC }, jobResult: 'success', testStep: 'success', bytes: own }
        : { legs, admitted: true, kind, binding, jobResult: 'skipped', bytes: null }));
    const recorded = (own, ...ids) => buildCleanupRecord({ claim, jobs: jobs(own), plan: planOf(...ids) })?.legs;
    for (const leg of ['J1.f', 'J7.d']) {
        const other = leg === 'J1.f' ? 'J7.d' : 'J1.f';
        assert.deepEqual(recorded(receipt({ onlyLeg: leg }), leg), { [leg]: { mayHaveLaunched: true, cleanup: 'complete' } });
        for (const wrong of [receipt({}), receipt({ onlyLeg: other }), receipt({ onlyLeg: leg, stripeFixturesRemoved: 'NOT_PROVEN' }), null])
            assert.equal(recorded(wrong, leg)[leg].cleanup, 'unproven');
        assert.equal(recorded(receipt({ onlyLeg: leg }), 'J1.f', 'J7.d')[other].cleanup, 'unproven', 'a one-leg receipt never covers the pair');
    }
    assert.equal(recorded(receipt({}), 'J1.f', 'J7.d')['J7.d'].cleanup, 'complete');
});
