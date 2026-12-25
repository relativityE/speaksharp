"use strict";
// #2225: the state-writer job entry point. It mirrors the producer's authority, takes the report only from this run's
// successful producer, reads from the REAL configured baseline, and succeeds only when one re-read snapshot holds the exact
// claim, the pinned base and a clearing J7.c record AND the unchanged gate admits it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, publishableReport } = require('../nightly-recovery-converge-cli.cjs');
const { NIGHTLY_LEG_RECOVERY_TARGET: T } = require('../nightly-recovery-record.cjs');
const { DEC16_CLEANUP_BASE_BYTES } = require('../nightly-recovery-converge.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const { gitStore } = require('./git-store.cjs');

const KEY = '2026-12-16-run-49809044924';
const SHA = 'c'.repeat(40);
const claim = { schema: 'speaksharp-nightly-claim/v1', slot: T.slot, runId: T.runId, attempt: 1, sourceSha: T.sourceSha,
    servedSha: T.servedSha, policyDigest: 'd'.repeat(64) };
const report = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: T.runId, attempt: 1, leg: 'J7.c' };
const line = (o) => `${JSON.stringify(o)}\n`;
const dec16 = (extra = {}) => gitStore({ [`occurrence/${KEY}.json`]: line(claim), ...extra });
const env = (s, over = {}) => {
    const runId = over.GITHUB_RUN_ID ?? '49950000002', sha = over.GITHUB_SHA ?? SHA;
    return { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main',
        NIGHTLY_RECOVERY_ACK: `RWT-INTERRUPTED-RUN-RECOVERY-DELETE@${sha}`, NIGHTLY_RECOVERY_SPEC: 'tests/live/nightly-leg-recovery.live.spec.ts',
        NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId, attempt: 1, sha, conclusion: 'success' }),
        NIGHTLY_RECOVERY_REPORT: JSON.stringify(report),
        NIGHTLY_CLEANUP_BASELINE_COMMIT: s.base, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-15', ...over };
};

test('writes both records bound to this dispatch; success needs the three records on the re-read snapshot AND the gate', async () => {
    const s = dec16();
    const r = await run(env(s), { api: s.api });
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: true, records: 'confirmed', admission: 'admitted' });
    assert.equal(s.text(`cleanup/${KEY}.json`), DEC16_CLEANUP_BASE_BYTES);
    assert.deepEqual(JSON.parse(s.text(`recovery/${KEY}/J7.c.json`)).recovery, { runId: '49950000002', attempt: 1, sha: SHA });
});

test('a fresh dispatch after a completed write: existing, zero writes, provenance kept, admitted', async () => {
    const s = dec16();
    await run(env(s), { api: s.api });
    const writes = s.writes();
    const r = await run(env(s, { GITHUB_RUN_ID: '49950000003', GITHUB_SHA: 'e'.repeat(40) }), { api: s.api });
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: 'existing', records: 'confirmed', admission: 'admitted' });
    assert.equal(s.writes(), writes);
    assert.equal(JSON.parse(s.text(`recovery/${KEY}/J7.c.json`)).recovery.runId, '49950000002');
});

test('Sam #2225 review 4: the gate alone is not proof — it admits an empty read, so the target records are required', async () => {
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-15', files: {} }).admitted, true);
    // Baseline after the target night: the canonical read skips Dec 16, so the claim is missing and nothing is written.
    const later = dec16();
    assert.deepEqual(await run(env(later, { NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-17' }), { api: later.api }),
        { written: false, reason: 'nightly-recovery-claim-unverified' });
    assert.equal(later.writes(), 0);
    // No target claim at all.
    const none = gitStore({});
    assert.deepEqual(await run(env(none), { api: none.api }), { written: false, reason: 'nightly-recovery-claim-unverified' });
    assert.equal(none.writes(), 0);
});

test('Sam #2225 review 4: the real configured baseline, never a default; missing or not-an-ancestor fails closed', async () => {
    for (const [over, reason] of [
        [{ NIGHTLY_CLEANUP_BASELINE_COMMIT: '' }, 'nightly-cleanup-baseline-not-installed'],
        [{ NIGHTLY_CLEANUP_BASELINE_DATE: undefined }, 'nightly-cleanup-baseline-not-installed'],
        [{ NIGHTLY_CLEANUP_BASELINE_COMMIT: '9'.repeat(40) }, 'nightly-cleanup-baseline-not-ancestor'],
    ]) {
        const s = dec16();
        assert.deepEqual(await run(env(s, over), { api: s.api }), { written: false, reason }, reason);
        assert.equal(s.writes(), 0);
    }
});

test('Sam #2225 review 4: an older unresolved night still holds; the write lands but is never reported as success', async () => {
    const s = dec16({ 'occurrence/2026-12-15.json': line({ ...claim, slot: '2026-12-15T03:00:00Z', runId: '49700000000' }) });
    const r = await run(env(s), { api: s.api });
    assert.equal(r.written, true);
    // Sam, 12-16: the J7.c records are confirmed, distinctly from the nightly still being held by the other night.
    assert.equal(r.records, 'confirmed');
    assert.equal(r.admission, 'nightly-prior-cleanup-record-missing');
});

test('Sam #2225 review 4: the report is bound to THIS run\'s successful producer; another run, attempt, commit or outcome is refused', async () => {
    const own = (s) => env(s);
    const producer = (s, p) => ({ NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ ...JSON.parse(own(s).NIGHTLY_RECOVERY_PRODUCER), ...p }) });
    for (const p of [{ runId: '49950000001' }, { attempt: 2 }, { sha: 'f'.repeat(40) }, { conclusion: 'failure' }, { extra: 1 }]) {
        const s = dec16();
        assert.deepEqual(await run(env(s, producer(s, p)), { api: s.api }), { written: false, reason: 'nightly-recovery-report-not-this-run' }, JSON.stringify(p));
        assert.equal(s.writes(), 0);
    }
    const s = dec16();
    assert.deepEqual(await run(env(s, { NIGHTLY_RECOVERY_PRODUCER: '' }), { api: s.api }), { written: false, reason: 'nightly-recovery-report-not-this-run' });
    const { J1E_RECOVERY_TARGET, J1E_RECOVERY_SPEC } = require('../nightly-recovery-record.cjs');
    const j1e = (conclusion, outcome) => env(s, { ...producer(s, { conclusion }),
        NIGHTLY_RECOVERY_SPEC: J1E_RECOVERY_SPEC, NIGHTLY_RECOVERY_PUBLISH_OUTCOME: outcome });
    for (const [conclusion, outcome] of [['failure', 'skipped'], ['failure', undefined], ['success', 'success']]) {
        assert.deepEqual(await run(j1e(conclusion, outcome), { api: s.api, target: J1E_RECOVERY_TARGET }),
            { written: false, reason: 'nightly-recovery-report-not-this-run' });
    }
    assert.deepEqual(await run(j1e('failure', 'success'), { api: s.api, target: J1E_RECOVERY_TARGET }),
        { written: false, reason: 'nightly-recovery-claim-unverified' });
    assert.equal(s.writes(), 0);
});

test('mirrors the producer authority and refuses bad inputs with nothing written', async () => {
    const cases = [
        [{ GITHUB_RUN_ATTEMPT: '2' }, 'nightly-recovery-writer-attempt-invalid'],
        [{ GITHUB_SHA: 'main' }, 'nightly-recovery-writer-attempt-invalid'],
        [{ GITHUB_REF: 'refs/heads/fix/x' }, 'nightly-recovery-writer-unauthorized'],
        [{ NIGHTLY_RECOVERY_ACK: 'RWT-INTERRUPTED-RUN-RECOVERY-DELETE@' + 'f'.repeat(40) }, 'nightly-recovery-writer-unauthorized'],
        [{ NIGHTLY_RECOVERY_ACK: 'RWT-DISPOSABLE-ACCOUNT-WRITES' }, 'nightly-recovery-writer-unauthorized'],
        [{ NIGHTLY_RECOVERY_SPEC: 'tests/live/interrupted-run-recovery.live.spec.ts' }, 'nightly-recovery-writer-unauthorized'],
        [{ NIGHTLY_RECOVERY_REPORT: 'nope' }, 'nightly-recovery-report-unreadable'],
        [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, accountId: 'x' }) }, 'nightly-recovery-report-shape'],
        [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, remaining: 1 }) }, 'nightly-recovery-record-unbuildable'],
        [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...report, status: 'HOLD_IDENTITY_MISMATCH' }) }, 'nightly-recovery-record-unbuildable'],
    ];
    for (const [over, reason] of cases) {
        const s = dec16();
        assert.deepEqual(await run(env(s, over), { api: s.api }), { written: false, reason }, reason);
        assert.equal(s.writes(), 0);
    }
    const other = gitStore({ [`occurrence/${KEY}.json`]: line({ ...claim, runId: '1' }) });
    assert.deepEqual(await run(env(other), { api: other.api }), { written: false, reason: 'nightly-recovery-claim-unverified' });
    const s = dec16();
    assert.deepEqual(await run(env(s), {}), { written: false, reason: 'nightly-recovery-writer-unbound' });
});

test('Sam #2225 review 4: a readback snapshot missing the records is not success, even though the gate would admit it', async () => {
    const s = dec16();
    let wrote = false;
    // After the write, the re-read listing comes back empty (a different or stale snapshot): the gate admits {}, so only the
    // explicit three-record check stands between it and a false success.
    const api = async (method, endpoint, body) => {
        if (method === 'PATCH') wrote = true;
        const r = await s.api(method, endpoint, body);
        return wrote && method === 'GET' && endpoint.includes('/trees/') ? { ...r, tree: [] } : r;
    };
    const r = await run(env(s), { api });
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: true, records: 'unverified', admission: 'nightly-recovery-readback-incomplete' });
});

test('Sam #2225 review 4: a readback cleanup record that differs from the pinned base is not success, even if the gate admits it', async () => {
    const s = dec16();
    let wrote = false;
    const altered = DEC16_CLEANUP_BASE_BYTES.replace('"J7.c":{"mayHaveLaunched":true,"cleanup":"unproven"}', '"J7.c":{"mayHaveLaunched":true,"cleanup":"complete"}');
    assert.notEqual(altered, DEC16_CLEANUP_BASE_BYTES);
    const api = async (method, endpoint, body) => {
        if (method === 'PATCH') wrote = true;
        const r = await s.api(method, endpoint, body);
        if (!wrote || method !== 'GET' || !endpoint.includes('/blobs/') || Buffer.from(r.content, 'base64').toString('utf8') !== DEC16_CLEANUP_BASE_BYTES) return r;
        return { ...r, size: Buffer.byteLength(altered), content: Buffer.from(altered).toString('base64') };
    };
    const r = await run(env(s), { api });
    assert.deepEqual({ written: r.written, records: r.records, admission: r.admission }, { written: true, records: 'unverified', admission: 'nightly-recovery-readback-incomplete' });
});

test('the producer publishes only the exact CLEARED 8-key report, compact, and nothing else', () => {
    assert.equal(publishableReport(`${JSON.stringify(report)}\n`), JSON.stringify(report));
    for (const bad of ['', 'nope', 'null', '[]', JSON.stringify({ ...report, accountId: 'x' }), JSON.stringify({ ...report, status: 'HOLD' }),
        JSON.stringify({ ...report, remaining: 1 }), JSON.stringify({ ...report, mode: 'detect' }), JSON.stringify({ ...report, deleted: 0 }),
        // Sam #2225 review: exact target binding and scalar types.
        JSON.stringify({ ...report, runId: '49809044925' }), JSON.stringify({ ...report, runId: 49809044924 }), JSON.stringify({ ...report, attempt: 2 }),
        JSON.stringify({ ...report, attempt: '1' }), JSON.stringify({ ...report, leg: 'J7.b' }), JSON.stringify({ ...report, leg: ['J7.c'] }),
        JSON.stringify({ ...report, found: '1' }), JSON.stringify({ ...report, status: { s: 'CLEARED' } })])
        assert.equal(publishableReport(bad), null, bad);
});

// Run 51804393186 (J1.a and J1.b, one account): the state writer for nightly-j1-recovery.live.spec.ts.
{
    const { J1AB_RECOVERY_TARGET: J1, J1AB_RECOVERY_SPEC } = require('../nightly-recovery-record.cjs');
    const { DEC25_CLEANUP_BASE_BYTES } = require('../nightly-recovery-converge.cjs');
    const { targetForSpec } = require('../nightly-recovery-converge-cli.cjs');
    const K = '2026-12-25-run-51804393186';
    const c = { schema: 'speaksharp-nightly-claim/v1', slot: J1.slot, runId: J1.runId, attempt: 1, sourceSha: J1.sourceSha, servedSha: J1.servedSha,
        policyDigest: 'faab848e6ebcc5bd7f06c074b8c214fad24fc8b42b590ac5fa647f780d724e2b' };
    const rep = { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0, runId: J1.runId, attempt: 1, leg: 'J1.a' };
    const store = (extra = {}) => gitStore({ [`occurrence/${K}.json`]: line(c), [`cleanup/${K}.json`]: DEC25_CLEANUP_BASE_BYTES, ...extra });
    // Gate 3 rejects every diagnostic run after the recovery: the producer is that failed job, with its report publication a success.
    const j1env = (s, over = {}) => env(s, { NIGHTLY_RECOVERY_SPEC: J1AB_RECOVERY_SPEC, NIGHTLY_RECOVERY_REPORT: JSON.stringify(rep), NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-25',
        NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: over.GITHUB_RUN_ID ?? '49950000002', attempt: 1, sha: over.GITHUB_SHA ?? SHA, conclusion: 'failure' }),
        NIGHTLY_RECOVERY_PUBLISH_OUTCOME: 'success', ...over });

    test('J1: the exact spec picks the J1 target; every other spec keeps its own', () => {
        assert.equal(targetForSpec(J1AB_RECOVERY_SPEC), J1);
        assert.notEqual(targetForSpec(J1AB_RECOVERY_SPEC.toUpperCase()), J1);
        assert.notEqual(targetForSpec('tests/live/nightly-leg-recovery.live.spec.ts'), J1);
    });

    test('J1: one cleared report writes the J1.a and J1.b records on the stored cleanup record, and leaves that record unchanged', async () => {
        const s = store();
        const r = await run(j1env(s), { api: s.api });
        assert.equal(r.records, 'confirmed');
        assert.ok(r.written === true || r.written === 'existing');
        assert.equal(s.text(`cleanup/${K}.json`), DEC25_CLEANUP_BASE_BYTES);
        for (const leg of ['J1.a', 'J1.b']) {
            const rec = JSON.parse(s.text(`recovery/${K}/${leg}.json`));
            assert.deepEqual({ leg: rec.leg, runId: rec.runId, outcome: rec.outcome, evidence: rec.evidence, recovery: rec.recovery },
                { leg, runId: J1.runId, outcome: 'cleared', evidence: { found: 1, deleted: 1, remaining: 0 }, recovery: { runId: '49950000002', attempt: 1, sha: SHA } });
        }
    });

    test('J1: negatives write nothing (wrong spec, a J1.b or other-run report, a hold, a passed or other-run producer, no successful publication, no stored cleanup record)', async () => {
        const cases = [
            [{ NIGHTLY_RECOVERY_SPEC: 'tests/live/nightly-leg-recovery.live.spec.ts' }, J1],
            [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...rep, leg: 'J1.b' }) }, undefined],
            [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...rep, runId: '51804393187' }) }, undefined],
            [{ NIGHTLY_RECOVERY_REPORT: JSON.stringify({ ...rep, status: 'HOLD_RUN_RESIDUE' }) }, undefined],
            [{ NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: '49950000002', attempt: 1, sha: SHA, conclusion: 'success' }) }, undefined],
            [{ NIGHTLY_RECOVERY_PUBLISH_OUTCOME: 'failure' }, undefined],
            [{ NIGHTLY_RECOVERY_PUBLISH_OUTCOME: '' }, undefined],
            [{ NIGHTLY_RECOVERY_PRODUCER: JSON.stringify({ runId: '49950000009', attempt: 1, sha: SHA, conclusion: 'failure' }) }, undefined],
            [{ NIGHTLY_RECOVERY_ACK: 'RWT-INTERRUPTED-RUN-RECOVERY-DELETE@' + 'd'.repeat(40) }, undefined],
        ];
        for (const [over, target] of cases) {
            const s = store();
            const before = s.writes();
            const r = await run(j1env(s, over), { api: s.api, ...(target ? { target } : {}) });
            assert.equal(r.written, false, JSON.stringify(over));
            assert.equal(s.writes(), before);
        }
        const missing = gitStore({ [`occurrence/${K}.json`]: line(c) });
        const r = await run(j1env(missing), { api: missing.api });
        assert.equal(r.written, false);
    });

    test('J1: the publish step passes only the exact cleared J1.a report', () => {
        assert.equal(publishableReport(JSON.stringify(rep), J1), JSON.stringify(rep));
        assert.equal(publishableReport(JSON.stringify({ ...rep, leg: 'J1.b' }), J1), null);
        assert.equal(publishableReport(JSON.stringify({ ...rep, remaining: 1 }), J1), null);
        assert.equal(publishableReport(JSON.stringify({ ...rep, scanned: 3 }), J1), null);
    });
}
