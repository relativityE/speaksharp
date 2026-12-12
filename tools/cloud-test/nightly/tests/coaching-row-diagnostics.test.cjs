"use strict";
// The coaching disposition names a failing row only by a fixed reviewed id, never by receipt text. Diagnostics only: which
// legs ran and every leg outcome are decided exactly as before, and J3 and J8 reporting is unchanged (shakeout 49002004878).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { runHostedCoaching } = require('../hosted-coaching-entry.cjs');
const { coachingPlan } = require('../hosted-coaching-plan.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { scoreDispatch } = require('../regression-run.cjs');
const { ROW_ALLOWLIST, SHARED, rowDiagnostics } = require('../coaching-row-allowlist.cjs');

const repo = 'relativityE/speaksharp', workflow = '.github/workflows/nightly-node.yml';
const checkoutSha = 'a'.repeat(40), servedSha = 'b'.repeat(40);
const env = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_WORKFLOW_REF: repo + '/' + workflow + '@refs/heads/main',
    GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '129', GITHUB_SHA: checkoutSha,
};
const PLANTED = Object.freeze(['PLANTED-DETAIL-7f3a', 'planted.person@example.test', 'PLANTED-QUOTE "say this"', 'PLANTED-STEP-91c2']);
const base = (extra) => [
    { step: 'receipt content-free', verdict: 'PASS' },
    ...extra,
    { step: 'run-owned cleanup', verdict: 'PASS' },
];

/** `rows` maps a suite of the dispatch to its product rows; suites not given get one shared PASS row. */
function fixture(dispatch, rows = {}, { telemetryVerified = true } = {}) {
    const plan = coachingPlan(dispatch);
    const suites = Object.keys(DISPATCHES.find((d) => d.id === dispatch).suites);
    const files = new Map(suites.map((suite) => [suite + '.receipt.json', JSON.stringify({
        suite, release: servedSha,
        testStatus: (rows[suite] ?? []).some((r) => r.verdict === 'FAIL') ? 'failed' : 'passed',
        rows: base(rows[suite] ?? [{ step: 'telemetry sent', verdict: 'PASS' }]),
    })]));
    const ports = {
        readGithub: async () => ({ id: 129, run_attempt: 1, repository: { full_name: repo }, head_repository: { full_name: repo }, event: 'schedule',
            head_branch: 'main', head_sha: checkoutSha, path: workflow, status: 'in_progress', created_at: '2026-12-11T03:00:01Z' }),
        discoverServed: async () => ({ allowed: true, state: 'SERVED', releaseSha: servedSha }),
        isAncestor: async () => true, readServedSha: async () => servedSha,
        readAuthorization: async () => {
            const bytes = Buffer.from(JSON.stringify({ schema: 'nightly-coaching-reservation/v1', runId: '129', attempt: 1, orchestrationSha: checkoutSha,
                servedSha, slot: '2026-12-11T03:00:00Z', dispatch, provider: plan.provider,
                providerGrant: plan.claudeLeg ? 'c88c231e-9362-46c3-bb30-5715005eb71a' : null,
                claudeLeg: plan.claudeLeg, requests: plan.requests, maxOwnedAccounts: 1 }));
            return { bytes, pinnedDigest: createHash('sha256').update(bytes).digest('hex') };
        },
        reserve: async () => true,
        launchBrowser: async ({ reservation }) => ({ drained: true, executed: true, reservation, files }),
        launchJ8: async ({ reservation }) => ({ drained: true, executed: true, reservation, files }),
        settle: async ({ reservation, files: f }) => ({ reservation, files: f, telemetryVerified }),
    };
    return { args: { env, checkoutSha, servedSha, dispatch, ports }, files, expected: DISPATCHES.find((d) => d.id === dispatch) };
}

test('a failing mapped row is named by its fixed id and verdict, never by its step text or detail', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [
        { step: 'signup', verdict: 'PASS' },
        { step: 'filler "uh" vs corpus', verdict: 'FAIL', detail: PLANTED[0] },
        { step: 'feedback diagnostic chain', verdict: 'FAIL', detail: PLANTED[1] },
    ] });
    const v = await runHostedCoaching(x.args);
    assert.equal(v.stop, false);
    assert.deepEqual(v.diagnostics.byOwner['J1.a'].notPassing, [{ id: 'filler-uh-corpus', verdict: 'FAIL' }]);
    assert.deepEqual(v.diagnostics.byOwner[SHARED].notPassing, [{ id: 'feedback-diagnostic-chain', verdict: 'FAIL' }]);
    const out = JSON.stringify(v);
    assert.ok(!out.includes('vs corpus') && !out.includes('diagnostic chain'), 'step text must not appear in the disposition');
});

test('planted detail, quotes and an unlisted step never reach the disposition; the unlisted row is only counted', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [
        { step: 'signup', verdict: 'FAIL', detail: PLANTED[0], evidence: { email: PLANTED[1] } },
        { step: 'coaching rendered', verdict: 'FAIL', detail: PLANTED[2] },
        { step: PLANTED[3], verdict: 'FAIL', detail: PLANTED[0] },
    ] });
    // Negative control: the scorer's own output DOES carry the planted bytes, so a leak would be visible to this test.
    // Markers are matched by their unique quote-free prefix, so JSON escaping cannot hide a leak or fake the control.
    const marks = PLANTED.map((p) => p.split(/[ "@]/)[0]);
    const scored = JSON.stringify(scoreDispatch(x.expected, x.files, servedSha).suites);
    for (const p of [marks[0], marks[2], marks[3]]) assert.ok(scored.includes(p), `control: the scorer carries ${p}`);
    const v = await runHostedCoaching(x.args);
    const out = JSON.stringify(v);
    for (const p of marks) assert.ok(!out.includes(p), `leaked ${p}`);
    assert.equal(v.diagnostics.unlisted, 1);
    assert.deepEqual(v.diagnostics.byOwner['J1.a'].notPassing.map((r) => r.id), ['signup', 'coaching-rendered']);
});

test('diagnostics never change which legs ran: J1.a, J1.b and J1.c keep the existing explicit-binding rule', async () => {
    for (const rows of [
        [{ step: 'telemetry sent', verdict: 'PASS' }, { step: 'coaching request budget', verdict: 'FAIL' }],
        [{ step: 'telemetry sent', verdict: 'PASS' }, { step: 'next Start', verdict: 'PASS' }],
        [{ step: 'signup', verdict: 'FAIL' }, { step: PLANTED[3], verdict: 'PASS' }],
    ]) {
        const v = await runHostedCoaching(fixture('J1', { 'open-mic-first-session': rows }).args);
        assert.deepEqual(v.executedLegs.filter((l) => l !== 'J1.d'), [], 'only a receipt-bound row (the J1.c short Stop) proves a J1 leg');
    }
    // Control: the receipt's own J1.c binding still proves J1.c, exactly as before.
    const bound = fixture('J1', { 'open-mic-first-session': [{ step: 'short-stop-no-save', verdict: 'PASS',
        evidence: { leg: 'J1.c', stopPressedWhileRecording: true } }] });
    assert.deepEqual((await runHostedCoaching(bound.args)).executedLegs.filter((l) => l !== 'J1.d'), ['J1.c']);
});

test('diagnostics never change a leg outcome', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [
        { step: 'next Start', verdict: 'PASS' }, { step: 'signup', verdict: 'FAIL' },
    ] });
    const v = await runHostedCoaching(x.args);
    assert.equal(v.legs['J1.b'], 'FAIL', 'the suite verdict still governs the leg outcome');
    const held = fixture('J1', { 'open-mic-first-session': [{ step: 'next Start', verdict: 'PASS' }] }, { telemetryVerified: false });
    assert.equal((await runHostedCoaching(held.args)).legs['J1.b'], 'HOLD');
});

test('J3 and J8 reporting is unchanged: no diagnostics key and the same execution rule', async () => {
    for (const dispatch of ['J3.a', 'J3.b', 'J8']) {
        const suites = Object.keys(DISPATCHES.find((d) => d.id === dispatch).suites);
        assert.ok(suites.every((s) => !ROW_ALLOWLIST.has(s)), `${dispatch} has no mapped suite`);
        const x = fixture(dispatch, Object.fromEntries(suites.map((s) => [s, [{ step: 'product assertion', verdict: 'FAIL', detail: PLANTED[0] }]])));
        const v = await runHostedCoaching(x.args);
        assert.equal('diagnostics' in v, false, `${dispatch} gains no diagnostics`);
        assert.ok(!JSON.stringify(v).includes(PLANTED[0]));
    }
    const j3 = await runHostedCoaching(fixture('J3.a', { 'focus-points-first-session': [{ step: 'product assertion', verdict: 'PASS' }] }).args);
    assert.deepEqual(j3.executedLegs, ['J3.a'], 'a single-leg suite still counts its own rows');
});

test('the map is well formed: unique ids per suite, owners are the dispatch legs or shared, at most 20 ids per owner', () => {
    const j1 = DISPATCHES.find((d) => d.id === 'J1');
    for (const [suite, map] of ROW_ALLOWLIST) {
        assert.ok(Object.keys(j1.suites).includes(suite), `${suite} is a J1 suite`);
        const ids = [...map.values()].map((r) => r.id);
        assert.equal(new Set(ids).size, ids.length, `${suite}: ids are unique`);
        for (const { id, leg } of map.values()) {
            assert.match(id, /^[a-z0-9][a-z0-9-]{0,63}$/);
            assert.ok(leg === SHARED || j1.suites[suite].includes(leg), `${suite}: ${id} owner ${leg} is a leg of that suite`);
        }
    }
    const many = Array.from({ length: 25 }, () => ({ assertion: 'signup', verdict: 'FAIL' }));
    const d = rowDiagnostics([{ suite: 'open-mic-first-session', assertions: many }]);
    assert.equal(d.byOwner['J1.a'].notPassing.length, 20);
    assert.equal(d.byOwner['J1.a'].truncated, 5);
    assert.deepEqual(rowDiagnostics([{ suite: 'not-mapped', assertions: [{ assertion: 'signup', verdict: 'FAIL' }] }]), { byOwner: {}, unlisted: 0 });
});

// Drift guard (one direction): every mapped step is still authored by the live journeys, so the map holds no invented or
// stale step. New steps the map does not list are surfaced at runtime as the `unlisted` count.
const LIVE = path.resolve(__dirname, '../../../../tests/live');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []);
const SOURCE = walk(LIVE).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
/** The text the live source must contain for one mapped step (templated and derived steps by their authored form). */
function authoredForm(step) {
    let m;
    if ((m = /^human: (.+)$/.exec(step))) return [`'${m[1]}'`];
    if ((m = /^filler "(um|uh|ah|you know)": transcript \/ display \/ saved$/.exec(step))) return ['": transcript / display / saved`'];
    if ((m = /^filler "(um|uh|ah|you know)" vs corpus$/.exec(step))) return ['" vs corpus`'];
    if ((m = /^filler count reference vs product \((um|uh|ah|you_know)\)$/.exec(step))) return ['filler count reference vs product (${'];
    if ((m = /^J1\.d:(.+)$/.exec(step))) return [`'${m[1]}'`];
    return [step];
}
const missingFromSource = (src) => [...ROW_ALLOWLIST].flatMap(([suite, map]) =>
    [...map.keys()].filter((step) => !authoredForm(step).every((form) => src.includes(form))).map((step) => `${suite}: ${step}`));

test('drift guard: every mapped step is authored by the live journeys', () => {
    assert.deepEqual(missingFromSource(SOURCE), []);
});

test('drift guard negative control: a step the live source no longer authors is reported', () => {
    const without = SOURCE.split('next take stopped, microphone off').join('');
    assert.deepEqual(missingFromSource(without), ['open-mic-first-session: next take stopped, microphone off']);
});

test('a lone mapped PASS row with verified telemetry never reports a leg as an executed PASS (review finding)', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [{ step: 'next Start', verdict: 'PASS' }] });
    const v = await runHostedCoaching(x.args);
    assert.equal(v.legs['J1.b'], 'PASS', 'precondition: the suite verdict is PASS');
    assert.ok(!v.executedLegs.includes('J1.b'), 'one row must not make J1.b an executed PASS');
});
