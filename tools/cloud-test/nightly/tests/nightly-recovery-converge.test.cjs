"use strict";
// #2225: the J7.c recovery of manual occurrence 2026-12-16-run-49809044924 finishes from a fresh runner after a crash, and
// the UNCHANGED prior-cleanup gate admits the result. Offline: an in-memory git store with real tree/commit/ref semantics.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { DEC16_CLEANUP_BASE, DEC16_CLEANUP_BASE_BYTES, DEC16_CLEANUP_BASE_SHA256, convergeRecoveryState } = require('../nightly-recovery-converge.cjs');
const { NIGHTLY_LEG_RECOVERY_TARGET: T, buildRecoveryRecord, writeRecoveryRecord } = require('../nightly-recovery-record.cjs');
const { priorCleanupAdmission, UNREADABLE } = require('../prior-cleanup-gate.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { gitStore } = require('./git-store.cjs');

const KEY = '2026-12-16-run-49809044924';
const claim = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1,
    sourceSha: T.sourceSha, servedSha: T.servedSha, policyDigest: 'd'.repeat(64) });
const cleared = Object.freeze({ mode: 'delete', status: 'CLEARED', runId: T.runId, attempt: 1, leg: 'J7.c', found: 1, deleted: 1, remaining: 0 });
const dispatch = (n) => ({ runId: String(49900000000 + n), attempt: 1, sha: String(n).repeat(40).slice(0, 40) });
const recordBy = (n) => buildRecoveryRecord({ claim, report: cleared, recovery: dispatch(n) });

const dec16 = () => gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify(claim)}\n`,
    'occurrence/2026-12-15.json': `${JSON.stringify({ ...claim, slot: '2026-12-15T03:00:00Z', runId: '49700000000' })}\n`,
    'cleanup/2026-12-15.json': `${JSON.stringify({ schema: 'speaksharp-nightly-cleanup/v1', slot: '2026-12-15T03:00:00Z', runId: '49700000000',
        attempt: 1, sourceSha: T.sourceSha, servedSha: T.servedSha, legs: Object.fromEntries(REQUIRED.map(l => [l, { mayHaveLaunched: true, cleanup: 'complete' }])) })}\n` });
const gate = (s) => priorCleanupAdmission({ baselineDate: '2026-12-15', files: s.files() });

test('the pinned base is Sam\'s exact retained bytes (not generated): 23 legs, 18 complete, 4 no-effects, J7.c unproven', () => {
    const source = require('node:fs').readFileSync(require.resolve('../nightly-recovery-converge.cjs'), 'utf8');
    assert.ok(!/REQUIRED\.map/.test(source), 'historical outcomes are never generated from the current leg list');
    assert.equal(createHash('sha256').update(DEC16_CLEANUP_BASE_BYTES).digest('hex'), DEC16_CLEANUP_BASE_SHA256);
    assert.equal(DEC16_CLEANUP_BASE_SHA256, '5b946825160f334c796e628b436b84a20b8e9e519f3cb1f89944c10bd03f41ef');
    assert.deepEqual(Object.keys(DEC16_CLEANUP_BASE.legs).sort(), [...REQUIRED].sort());
    const count = {}; for (const v of Object.values(DEC16_CLEANUP_BASE.legs)) count[v.cleanup] = (count[v.cleanup] ?? 0) + 1;
    assert.deepEqual(count, { complete: 18, 'no-effects': 4, unproven: 1 });
    assert.equal(DEC16_CLEANUP_BASE.legs['J7.c'].cleanup, 'unproven');
});

test('the original Dec 16 shape (claim only) is refused today, and the old single-file writer cannot fix it', async () => {
    const s = dec16();
    assert.deepEqual(gate(s), { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: KEY });
    // Negative control: the J7.c record alone (the pre-#2225 writer) leaves the night unadmitted.
    assert.equal((await writeRecoveryRecord({ claim, record: recordBy(1), api: s.api })).written, true);
    assert.deepEqual(gate(s), { admitted: false, reason: 'nightly-prior-cleanup-record-missing', slot: KEY });
});

test('one compare-and-swap commit writes both records; the unchanged gate then admits', async () => {
    const s = dec16(); const before = s.head();
    const r = await convergeRecoveryState({ claim, record: recordBy(1), api: s.api });
    assert.equal(r.written, true);
    assert.deepEqual(r.paths, [`cleanup/${KEY}.json`, `recovery/${KEY}/J7.c.json`]);
    assert.deepEqual(s.calls.filter(c => c.method === 'PATCH').map(c => c.body.force), [false]);
    assert.equal(s.text(`cleanup/${KEY}.json`), DEC16_CLEANUP_BASE_BYTES);
    assert.notEqual(s.head(), before);
    assert.deepEqual(gate(s), { admitted: true, checked: 2 });
});

test('crash window A: the DB recovery committed and the runner died before any state write; a fresh dispatch converges', async () => {
    // Runner A never reached the writer: state is the original shape. Dispatch B (other identity) writes both, gate admits.
    const s = dec16();
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(2), api: s.api })).written, true);
    assert.equal(JSON.parse(s.text(`recovery/${KEY}/J7.c.json`)).recovery.runId, dispatch(2).runId);
    assert.equal(gate(s).admitted, true);
});

test('crash window B: A committed both records and died before reporting; B validates them, keeps A\'s provenance, writes nothing', async () => {
    const s = dec16();
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(1), api: s.api })).written, true);
    const head = s.head(), writes = s.writes(), stored = s.text(`recovery/${KEY}/J7.c.json`);
    // B builds its own record with its own dispatch identity; it must not compare bytes, only validate what is stored.
    const b = await convergeRecoveryState({ claim, record: recordBy(2), api: s.api });
    assert.deepEqual(b, { written: 'existing', stateCommit: head });
    assert.equal(s.writes(), writes, 'zero new writes');
    assert.equal(s.text(`recovery/${KEY}/J7.c.json`), stored, 'A\'s writer provenance preserved');
    assert.equal(JSON.parse(stored).recovery.runId, dispatch(1).runId);
    assert.equal(gate(s).admitted, true);
});

test('crash between files cannot happen (one commit), but a partial state from any source converges by writing only what is missing', async () => {
    const onlyRecovery = dec16();
    await writeRecoveryRecord({ claim, record: recordBy(1), api: onlyRecovery.api });
    const r1 = await convergeRecoveryState({ claim, record: recordBy(2), api: onlyRecovery.api });
    assert.deepEqual(r1.paths, [`cleanup/${KEY}.json`]);
    assert.equal(JSON.parse(onlyRecovery.text(`recovery/${KEY}/J7.c.json`)).recovery.runId, dispatch(1).runId);
    assert.equal(gate(onlyRecovery).admitted, true);
});

test('the PATCH landed but its response was lost: unconfirmed, and the re-run converges with zero writes', async () => {
    const s = dec16();
    const lossy = async (m, e, b) => { const r = await s.api(m, e, b); if (m === 'PATCH') throw Error('socket hang up'); return r; };
    assert.deepEqual(await convergeRecoveryState({ claim, record: recordBy(1), api: lossy }),
        { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' });
    const w = s.writes();
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(2), api: s.api })).written, 'existing');
    assert.equal(s.writes(), w);
    assert.equal(gate(s).admitted, true);
});

test('a concurrent state write between read and PATCH is refused by the non-forced update, and the re-run converges on top of it', async () => {
    const s = dec16();
    let raced = false;
    const racing = async (m, e, b) => {
        if (m === 'PATCH' && !raced) { raced = true; await writeRecoveryRecord({ claim: { ...claim }, record: recordBy(9), api: s.api }); }
        return s.api(m, e, b);
    };
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(1), api: racing })).written, 'unconfirmed');
    assert.equal(s.text(`cleanup/${KEY}.json`), undefined, 'the lost race wrote nothing');
    const r = await convergeRecoveryState({ claim, record: recordBy(1), api: s.api });
    assert.deepEqual(r.paths, [`cleanup/${KEY}.json`]);
    assert.equal(gate(s).admitted, true);
});

test('never overwrites: a different base, a non-clearing recovery file, or a different claim refuses with nothing written', async () => {
    for (const [name, extra, reason] of [
        ['base with J7.c complete', { [`cleanup/${KEY}.json`]: `${JSON.stringify({ ...DEC16_CLEANUP_BASE, legs: { ...DEC16_CLEANUP_BASE.legs, 'J7.c': { mayHaveLaunched: true, cleanup: 'complete' } } })}\n` }, 'nightly-recovery-base-differs'],
        ['base without final LF', { [`cleanup/${KEY}.json`]: JSON.stringify(DEC16_CLEANUP_BASE) }, 'nightly-recovery-base-differs'],
        ['held recovery', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), outcome: 'held' })}\n` }, 'nightly-recovery-record-already-written'],
        ['unreadable recovery', { [`recovery/${KEY}/J7.c.json`]: 'not json' }, 'nightly-recovery-record-already-written'],
        ['recovery without provenance', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), recovery: undefined })}\n` }, 'nightly-recovery-record-already-written'],
        ['self-recovering provenance', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), recovery: { ...dispatch(1), runId: T.runId } })}\n` }, 'nightly-recovery-record-already-written'],
        ['re-run provenance', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), recovery: { ...dispatch(1), attempt: 2 } })}\n` }, 'nightly-recovery-record-already-written'],
        ['branch-name provenance', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), recovery: { ...dispatch(1), sha: 'main' } })}\n` }, 'nightly-recovery-record-already-written'],
        ['uncleared evidence', { [`recovery/${KEY}/J7.c.json`]: `${JSON.stringify({ ...recordBy(1), evidence: { found: 1, deleted: 0, remaining: 1 } })}\n` }, 'nightly-recovery-record-already-written'],
    ]) {
        const s = gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify(claim)}\n`, ...extra });
        assert.deepEqual(await convergeRecoveryState({ claim, record: recordBy(1), api: s.api }), { written: false, reason }, name);
        assert.equal(s.writes(), 0, name);
    }
    const other = gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify({ ...claim, policyDigest: 'e'.repeat(64) })}\n` });
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(1), api: other.api })).reason, 'nightly-recovery-claim-mismatch');
    const none = gitStore({});
    assert.equal((await convergeRecoveryState({ claim, record: recordBy(1), api: none.api })).reason, 'nightly-recovery-claim-missing');
    assert.equal(other.writes() + none.writes(), 0);
});

test('refuses before any call: unbound claim, an unproven or uncleared record, or a base that is not the pinned bytes', async () => {
    const s = dec16();
    const cases = [
        [{ claim: { ...claim, runId: '101' }, record: recordBy(1) }, 'nightly-recovery-claim-unbound'],
        [{ claim, record: null }, 'nightly-recovery-record-unbound'],
        [{ claim, record: { ...recordBy(1), evidence: { found: 1, deleted: 1, remaining: 1 } } }, 'nightly-recovery-record-unbound'],
    ];
    for (const [input, reason] of cases) assert.deepEqual(await convergeRecoveryState({ ...input, api: s.api }), { written: false, reason });
    assert.equal(s.calls.length, 0);
});

test('Sam #2225 review 1: the built-in pin is the only authority; altered outcomes with their own matching hash are refused before any call', async () => {
    const s = dec16();
    const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
    const altered = DEC16_CLEANUP_BASE_BYTES.replace('"J1.a":{"mayHaveLaunched":true,"cleanup":"complete"}', '"J1.a":{"mayHaveLaunched":true,"cleanup":"unproven"}');
    assert.notEqual(altered, DEC16_CLEANUP_BASE_BYTES);
    for (const override of [{ baseBytes: altered, baseSha256: sha(altered) }, { baseBytes: altered }, { baseSha256: sha(altered) },
        { baseBytes: DEC16_CLEANUP_BASE_BYTES, baseSha256: DEC16_CLEANUP_BASE_SHA256 }, { base: DEC16_CLEANUP_BASE }]) {
        assert.deepEqual(await convergeRecoveryState({ claim, record: recordBy(1), api: s.api, ...override }),
            { written: false, reason: 'nightly-recovery-base-override' }, Object.keys(override).join());
    }
    assert.equal(s.calls.length, 0);
});

test('Sam #2225 review 2: an existing recovery file never stands in for the claim; a missing or changed claim refuses', async () => {
    const rec = `${JSON.stringify(recordBy(1))}\n`;
    const missing = gitStore({ [`recovery/${KEY}/J7.c.json`]: rec, [`cleanup/${KEY}.json`]: DEC16_CLEANUP_BASE_BYTES });
    assert.deepEqual(await convergeRecoveryState({ claim, record: recordBy(2), api: missing.api }), { written: false, reason: 'nightly-recovery-claim-missing' });
    const changed = gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify({ ...claim, servedSha: 'b'.repeat(40) })}\n`,
        [`recovery/${KEY}/J7.c.json`]: rec, [`cleanup/${KEY}.json`]: DEC16_CLEANUP_BASE_BYTES });
    assert.deepEqual(await convergeRecoveryState({ claim, record: recordBy(2), api: changed.api }), { written: false, reason: 'nightly-recovery-claim-mismatch' });
    assert.equal(missing.writes() + changed.writes(), 0);
});


// J1.e's original cleanup record already exists. Only the exact leg receipt may be added.
test('Dec 19 J1.e recovery needs existing cleanup bytes and writes only its own leg receipt', async () => {
    const { J1E_RECOVERY_TARGET: target } = require('../nightly-recovery-record.cjs');
    const { DEC19_CLEANUP_BASE } = require('../nightly-recovery-converge.cjs');
    const key = '2026-12-19-run-50509789181';
    const claim = {schema:'speaksharp-nightly-claim/v1',slot:target.slot,runId:target.runId,attempt:1,
        sourceSha:target.sourceSha,servedSha:target.servedSha,policyDigest:'a'.repeat(64)};
    const report = {...cleared,runId:target.runId,leg:target.leg};
    const record = buildRecoveryRecord({claim,report,target,recovery:dispatch(7)});
    const occurrence = {[ `occurrence/${key}.json` ]: JSON.stringify(claim)+'\n'};
    const missing = gitStore(occurrence);
    assert.equal((await convergeRecoveryState({claim,record,target,api:missing.api})).reason,'nightly-recovery-base-missing');
    assert.equal(missing.writes(),0);
    const path = `cleanup/${key}.json`;
    const saved = JSON.stringify(DEC19_CLEANUP_BASE)+'\n';
    const exact = gitStore({...occurrence,[path]:saved});
    assert.deepEqual((await convergeRecoveryState({claim,record,target,api:exact.api})).paths,[`recovery/${key}/J1.e.json`]);
    assert.equal(exact.text(path),saved);
    assert.equal((await convergeRecoveryState({claim,record,target,api:exact.api})).written,'existing');
});
