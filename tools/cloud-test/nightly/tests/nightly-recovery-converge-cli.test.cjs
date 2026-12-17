"use strict";
// #2225: the state-writer job entry point. Its only account input is the content-free delete report; it converges both
// Dec 16 records and succeeds only when the UNCHANGED gate admits the re-read state.
const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../nightly-recovery-converge-cli.cjs');
const { NIGHTLY_LEG_RECOVERY_TARGET: T } = require('../nightly-recovery-record.cjs');
const { DEC16_CLEANUP_BASE_BYTES } = require('../nightly-recovery-converge.cjs');
const { gitStore } = require('./git-store.cjs');

const KEY = '2026-12-16-run-49809044924';
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1, sourceSha: T.sourceSha,
    servedSha: T.servedSha, policyDigest: 'd'.repeat(64) };
const report = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: T.runId, attempt: 1, leg: 'J7.c' };
const env = (over = {}) => ({ GITHUB_RUN_ID: '49950000002', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'c'.repeat(40),
    NIGHTLY_RECOVERY_REPORT: JSON.stringify(report), ...over });
const dec16 = () => gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify(claim)}\n` });

test('writes both records bound to this dispatch and succeeds only on the gate admitting the re-read state', async () => {
    const s = dec16();
    const r = await run(env(), { api: s.api });
    assert.equal(r.written, true);
    assert.equal(r.admission, 'admitted');
    assert.equal(s.text(`cleanup/${KEY}.json`), DEC16_CLEANUP_BASE_BYTES);
    assert.deepEqual(JSON.parse(s.text(`recovery/${KEY}/J7.c.json`)).recovery, { runId: '49950000002', attempt: 1, sha: 'c'.repeat(40) });
});

test('a fresh dispatch after a completed write: existing, zero writes, provenance kept, admitted', async () => {
    const s = dec16();
    await run(env(), { api: s.api });
    const writes = s.writes();
    const r = await run(env({ GITHUB_RUN_ID: '49950000003', GITHUB_SHA: 'e'.repeat(40) }), { api: s.api });
    assert.deepEqual({ written: r.written, admission: r.admission }, { written: 'existing', admission: 'admitted' });
    assert.equal(s.writes(), writes);
    assert.equal(JSON.parse(s.text(`recovery/${KEY}/J7.c.json`)).recovery.runId, '49950000002');
});

test('refuses with nothing written: re-run attempt, bad identity, unreadable or extra-field report, uncleared report, wrong claim', async () => {
    const cases = [
        [env({ GITHUB_RUN_ATTEMPT: '2' }), 'nightly-recovery-writer-attempt-invalid'],
        [env({ GITHUB_SHA: 'main' }), 'nightly-recovery-writer-attempt-invalid'],
        [env({ NIGHTLY_RECOVERY_REPORT: 'nope' }), 'nightly-recovery-report-unreadable'],
        [env({ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, accountId: 'x' }) }), 'nightly-recovery-report-shape'],
        [env({ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, remaining: 1 }) }), 'nightly-recovery-record-unbuildable'],
        [env({ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, status: 'HOLD_IDENTITY_MISMATCH' }) }), 'nightly-recovery-record-unbuildable'],
        [env({ GITHUB_RUN_ID: T.runId }), 'nightly-recovery-record-unbuildable'],
    ];
    for (const [e, reason] of cases) {
        const s = dec16();
        assert.deepEqual(await run(e, { api: s.api }), { written: false, reason }, reason);
        assert.equal(s.writes(), 0);
    }
    const other = gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify({ ...claim, runId: '1' })}\n` });
    assert.deepEqual(await run(env(), { api: other.api }), { written: false, reason: 'nightly-recovery-claim-unverified' });
    assert.equal(other.writes(), 0);
    assert.deepEqual(await run(env(), {}), { written: false, reason: 'nightly-recovery-writer-unbound' });
});

test('a write the gate still refuses is not success: another later night without cleanup proof holds the result', async () => {
    const s = gitStore({ [`occurrence/${KEY}.json`]: `${JSON.stringify(claim)}\n`,
        'occurrence/2026-12-17.json': `${JSON.stringify({ ...claim, slot: '2026-12-17T03:00:00Z', runId: '49960000000' })}\n` });
    const r = await run(env(), { api: s.api });
    assert.equal(r.written, true);
    assert.equal(r.admission, 'nightly-prior-cleanup-record-missing');
});
