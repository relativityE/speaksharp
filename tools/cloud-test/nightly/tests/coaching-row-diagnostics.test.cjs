"use strict";
// The coaching disposition names a failing row only by a fixed reviewed id, never by receipt text. Diagnostics only: which
// legs ran and every leg outcome are decided exactly as before, and J8 reporting is unchanged (shakeout 49002004878). J1 was
// mapped first; J3.a and J3.b follow the same rule because their FAILs in that run named no row either.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { runHostedCoaching } = require('../hosted-coaching-entry.cjs');
const { coachingPlan } = require('../hosted-coaching-plan.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { scoreDispatch } = require('../regression-run.cjs');
const { ROW_ALLOWLIST, ORDINARY_ROW_ALLOWLIST, SHARED, rowDiagnostics, readDiagnostics, bareDiagnostics } = require('../coaching-row-allowlist.cjs');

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

const { withSettlement } = require('./settled-files.cjs');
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
        settle: async ({ reservation, files: f }) => ({ reservation, files: withSettlement(f), telemetryVerified }),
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

test('diagnostics never change which legs ran: J1.a and J1.b keep the existing explicit-binding rule', async () => {
    for (const rows of [
        [{ step: 'telemetry sent', verdict: 'PASS' }, { step: 'coaching request budget', verdict: 'FAIL' }],
        [{ step: 'telemetry sent', verdict: 'PASS' }, { step: 'next Start', verdict: 'PASS' }],
        [{ step: 'signup', verdict: 'FAIL' }, { step: PLANTED[3], verdict: 'PASS' }],
    ]) {
        const v = await runHostedCoaching(fixture('J1', { 'open-mic-first-session': rows }).args);
        assert.deepEqual(v.executedLegs.filter((l) => l !== 'J1.d'), [], 'only a receipt-bound row (the J1.c short Stop) proves a J1 leg');
    }
    // G10 (Dec 25): J1.c is no longer a leg of J1's dispatch (it runs on its own account), so J1's in-journey short Stop, even
    // bound to J1.c, credits no J1 leg: J1.c's execution comes only from its own receipt.
    const bound = fixture('J1', { 'open-mic-first-session': [{ step: 'short-stop-no-save', verdict: 'PASS',
        evidence: { leg: 'J1.c', stopPressedWhileRecording: true } }] });
    assert.deepEqual((await runHostedCoaching(bound.args)).executedLegs, []);
});

test('explicit J1 product observations credit execution without converting failures to passes', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [
        { step: 'filler "uh" vs corpus', verdict: 'FAIL', evidence: { leg: 'J1.a' } },
        { step: 'coaching differs between takes', verdict: 'FAIL', evidence: { leg: 'J1.b' } },
        { step: 'short-stop-no-save', verdict: 'HOLD', evidence: { leg: 'J1.c' } },
    ] });
    const v = await runHostedCoaching(x.args);
    assert.deepEqual(v.executedLegs.filter(leg => leg !== 'J1.d'), ['J1.a', 'J1.b']);
    assert.equal(v.legs['J1.a'], 'FAIL');
    assert.equal(v.legs['J1.b'], 'FAIL');
});

test('J1.b that recorded its repeat but got no second answer ran and is held: never NOT RUN, never PASS (nightly 52052101790)', async () => {
    const differs = { step: 'coaching differs between takes', verdict: 'HOLD', evidence: { leg: 'J1.b' } }, stopped = { step: 'repeated take stopped, microphone off', verdict: 'PASS' };
    const own = { step: 'filler "uh" vs corpus', verdict: 'PASS', evidence: { leg: 'J1.a' } };
    const seen = async (rows) => { const v = await runHostedCoaching(fixture('J1', { 'open-mic-first-session': rows }).args); return [v.executedLegs, v.legs['J1.b']]; };
    assert.deepEqual(await seen([own, stopped, differs]), [['J1.a', 'J1.b'], 'HOLD']);
    // The held row alone, or a repeat not proven recorded and stopped once, is not proof that the leg ran.
    for (const rows of [[own, differs], [own, stopped], [own, { ...stopped, verdict: 'HOLD' }, differs], [own, { ...stopped, verdict: 'FAIL' }, differs], [own, stopped, stopped, differs],
        [own, stopped, { ...differs, evidence: {} }], [own, stopped, { ...differs, evidence: { leg: 'J1.a' } }], [own, stopped, differs, differs]])
        assert.ok(!(await seen(rows))[0].includes('J1.b'), JSON.stringify(rows.map((r) => [r.step, r.verdict])));
});

test('shared, misbound or duplicate assertions cannot grant J1 execution credit', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [
        { step: 'telemetry sent', verdict: 'PASS', evidence: { leg: 'J1.a' } },
        { step: 'filler "um" vs corpus', verdict: 'PASS', evidence: { leg: 'J1.b' } },
        { step: 'coaching differs between takes', verdict: 'FAIL', evidence: { leg: 'J1.b' } },
        { step: 'coaching differs between takes', verdict: 'PASS', evidence: { leg: 'J1.b' } },
    ] });
    const v = await runHostedCoaching(x.args);
    assert.deepEqual(v.executedLegs.filter(leg => leg !== 'J1.d'), []);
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

test('publishes only fixed telemetry and marker failure kinds from observed rows', async () => {
    const bind = ['focus-points-session', 'J3.a'];
    const run = rows => runHostedCoaching(fixture(bind[1], { [bind[0]]: rows }).args);
    for (const [events, undecodable, blindBeacons, kind, eventlessBodies] of [
        [1, 2, 0, 'telemetry-undecodable-body'], [0, 0, 2, 'telemetry-no-readable-bodies'], [0, 0, 0, 'telemetry-no-events'],
        // Sam, 15 Dec (#9): request-level eventless count; undecodable still wins, and an eventless body beats a blind beacon.
        [0, 0, 2, 'telemetry-eventless-body', 1], [0, 0, 0, 'telemetry-eventless-body', 3], [0, 1, 0, 'telemetry-undecodable-body', 3],
    ]) {
        const v = await run([{ step: 'telemetry decodable', verdict: 'FAIL', detail: PLANTED[0], evidence: { events, undecodable, blindBeacons, private: PLANTED[1], ...(eventlessBodies === undefined ? {} : { eventlessBodies }) } }]);
        assert.deepEqual(v.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'telemetry-decodable', verdict: 'FAIL', kind }]);
        assert.equal(v.legs['J3.a'], 'FAIL');
        assert.doesNotMatch(JSON.stringify(v), /PLANTED|"events":|"blindBeacons":|"eventlessBodies":/);
    }
    const bounds = 'ok@12.345..12.678,late@23.450..24.000';
    const one = await run([{ step: 'marker timing vs audio', verdict: 'FAIL', evidence: { perPoint: bounds } }]);
    assert.deepEqual(one.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late' }]);
    assert.ok(!JSON.stringify(one).includes('23.450'));
    // Exercise the real receipt-to-uploaded-disposition path. Keep only a named relationship, never timestamps, text or counts.
    const focusEvidence = { perPoint: bounds, focusControllerArrivalSamples: 2, focusControllerArrivalFirstMs: 21979,
        focusControllerArrivalLastMs: 23691, focusControllerArrivalTruncated: false, focusPoint3ObservedMs: 23027,
        focusPoint3ControllerArrivalsBeforeObservation: 1, private: PLANTED[1] };
    for (const verdict of ['FAIL', 'HOLD']) {
        const evidence = { ...focusEvidence };
        const d = await run([{ step: 'marker timing vs audio', verdict, detail: PLANTED[0], evidence }]);
        assert.deepEqual(d.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'marker-timing-vs-audio', verdict,
            ...(verdict === 'FAIL' ? { kind: 'marker-late' } : {}), focusArrival: 'focus-controller-arrival-before-observation' }]);
        assert.doesNotMatch(JSON.stringify(d), /PLANTED|21979|23691|23027|focusControllerArrivalSamples/);
    }
    for (const [extra, expected] of [
        [{ focusControllerArrivalSamples: 0, focusControllerArrivalFirstMs: null, focusControllerArrivalLastMs: null,
            focusPoint3ControllerArrivalsBeforeObservation: 0 }, 'focus-controller-no-arrival-samples'],
        [{ focusPoint3ObservedMs: null, focusPoint3ControllerArrivalsBeforeObservation: null }, 'focus-controller-arrivals-marker-unobserved'],
        [{ focusPoint3ObservedMs: 20000, focusPoint3ControllerArrivalsBeforeObservation: 0 }, 'focus-controller-arrivals-after-observation'],
        [{ focusControllerArrivalSamples: 32, focusControllerArrivalTruncated: true }, 'focus-arrival-samples-truncated'],
    ]) {
        const d = await run([{ step: 'marker timing vs audio', verdict: 'FAIL', evidence: { ...focusEvidence, ...extra } }]);
        assert.equal(d.diagnostics.byOwner['J3.a'].notPassing[0].focusArrival, expected);
    }
    const duplicated = await run([1, 2].map(() => ({ step: 'marker timing vs audio', verdict: 'FAIL', evidence: focusEvidence })));
    assert.ok(duplicated.diagnostics.byOwner['J3.a'].notPassing.every(r => !('focusArrival' in r)));
    const inconsistent = await run([{ step: 'marker timing vs audio', verdict: 'FAIL',
        evidence: { ...focusEvidence, focusPoint3ControllerArrivalsBeforeObservation: 0 } }]);
    assert.deepEqual(inconsistent.diagnostics.byOwner['J3.a'].notPassing,
        [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late' }]);
    // Each proven late point keeps its own band through the same path; no second value is ever published beside it.
    const late = (evidence, verdict = 'FAIL') => run([{ step: 'marker timing vs audio', verdict, evidence }])
        .then(d => d.diagnostics.byOwner['J3.a'].notPassing[0]);
    const twoLate = { perPoint: 'late@11.500..12.000,ok@9.000..9.500,ok-unspoken,late@40.000..41.000', lateMarkers: '1:under-1s,4:over-10s' };
    assert.deepEqual(await late(twoLate), { id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late',
        latePoints: [{ point: 1, band: 'under-1s' }, { point: 4, band: 'over-10s' }] });
    assert.deepEqual((await late({ perPoint: 'late@11.500..12.000,no-live-change', lateMarkers: '1:1-to-3s' })).latePoints, [{ point: 1, band: '1-to-3s' }]);
    // PO 2026-12-25: a correct late green passes, so it is never published as the reason a row failed. Its time is in markerTiming, on every verdict.
    assert.deepEqual(await late({ perPoint: 'ok-late@11.500..12.000,no-live-change', lateMarkers: '1:1-to-3s' }),
        { id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-no-live-change' });
    // Missing, contradictory or planted pairs publish no band, and never disturb the verdict or its kind.
    for (const lateMarkers of [undefined, 'none', '1:under-1s', '2:under-1s,4:over-10s', '4:over-10s,1:under-1s', '1:under-1s,1:over-10s',
        '1:11.500,4:over-10s', `1:${PLANTED[0]},4:over-10s`, '1:under-1s,4:over-10s,', 7])
        assert.deepEqual(await late({ ...twoLate, lateMarkers }), { id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late' }, String(lateMarkers));
    assert.equal('latePoints' in await late({ perPoint: 'uncertain-late@8.500..11.600', lateMarkers: '1:under-1s' }, 'HOLD'), false);
    // J3.b runs the same helper, so the same valid pair is published there too, at both boundaries; a pair its verdicts do not prove is not.
    const row = { step: 'marker timing vs audio', verdict: 'FAIL', detail: 'a marker changed late', evidence: twoLate };
    const x = fixture('J3.b', { 'focus-points-partial': [row] });
    const b = await runHostedCoaching(x.args);
    const pairs = [{ point: 1, band: 'under-1s' }, { point: 4, band: 'over-10s' }];
    assert.deepEqual(b.diagnostics.byOwner['J3.b'].notPassing, [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late', latePoints: pairs }]);
    assert.equal(b.legs['J3.b'], 'FAIL');
    for (const lateMarkers of ['1:under-1s', `1:${PLANTED[0]},4:over-10s`]) {
        const refused = await runHostedCoaching(fixture('J3.b', { 'focus-points-partial': [{ ...row, evidence: { ...twoLate, lateMarkers } }] }).args);
        assert.deepEqual(refused.diagnostics.byOwner['J3.b'].notPassing, [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late' }], lateMarkers);
    }
    assert.deepEqual(scoreDispatch(x.expected, x.files, servedSha).suites[0].assertions.filter((r) => r.assertion === row.step),
        [{ assertion: row.step, verdict: 'FAIL', failureKind: 'marker-late', latePoints: pairs, reason: row.detail }]);
    assert.deepEqual(rowDiagnostics([{ suite: 'focus-points-partial', assertions: [{ assertion: row.step, verdict: 'FAIL', failureKind: 'marker-late',
        latePoints: [{ point: 1, band: 'under-1s' }] }] }], { dispatchSuites: { 'focus-points-partial': ['J3.b'] } }).byOwner['J3.b'].notPassing,
    [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late', latePoints: [{ point: 1, band: 'under-1s' }] }]);
    const many = await run([{ step: 'marker timing vs audio', verdict: 'FAIL', evidence: { perPoint: bounds + ',no-live-change' } }]);
    assert.equal(many.diagnostics.byOwner['J3.a'].notPassing[0].kind, 'marker-multiple-violations');
    const forged = rowDiagnostics([{ suite: bind[0], assertions: [
        { assertion: 'marker timing vs audio', verdict: 'FAIL', failureKind: 'telemetry-no-events', focusArrival: PLANTED[2],
            latePoints: [{ point: 1, band: PLANTED[0] }] },
        { assertion: 'telemetry decodable', verdict: 'FAIL', failureKind: PLANTED[0], latePoints: [{ point: 1, band: 'under-1s' }] },
    ] }], { dispatchSuites: { [bind[0]]: [bind[1]] } });
    assert.deepEqual(forged.byOwner[bind[1]].notPassing, [
        { id: 'marker-timing-vs-audio', verdict: 'FAIL' }, { id: 'telemetry-decodable', verdict: 'FAIL' },
    ]);
});

test('J8 reporting is unchanged: no diagnostics key', async () => {
    const suites = Object.keys(DISPATCHES.find((d) => d.id === 'J8').suites);
    assert.ok(suites.every((s) => !ROW_ALLOWLIST.has(s) && !ORDINARY_ROW_ALLOWLIST.has(s)), 'J8 has no mapped suite');
    const x = fixture('J8', Object.fromEntries(suites.map((s) => [s, [{ step: 'product assertion', verdict: 'FAIL', detail: PLANTED[0] }]])));
    const v = await runHostedCoaching(x.args);
    assert.equal('diagnostics' in v, false, 'J8 gains no diagnostics');
    assert.ok(!JSON.stringify(v).includes(PLANTED[0]));
});

test('J3.a and J3.b name a failing row by its fixed id, never by text, and nothing else in the disposition changes', async () => {
    for (const [dispatch, suite, extra] of [
        ['J3.a', 'focus-points-session', { step: 'Focus Edit cancel keeps the set', id: 'focus-edit-cancel-keeps-the-set' }],
        ['J3.b', 'focus-points-partial', { step: 'J3.b: repeat take saved and reopened against the fixture', id: 'repeat-take-saved-and-reopened' }],
    ]) {
        const rows = [
            { step: 'sign-in', verdict: 'PASS' },
            { step: 'marker timing vs audio', verdict: 'FAIL', detail: PLANTED[0], evidence: { who: PLANTED[1] } },
            { step: extra.step, verdict: 'HOLD', detail: `not reached: ${PLANTED[2]}` },
            { step: PLANTED[3], verdict: 'FAIL', detail: PLANTED[0] },
        ];
        const v = await runHostedCoaching(fixture(dispatch, { [suite]: rows }).args);
        assert.deepEqual(v.diagnostics, { byOwner: { [dispatch]: { notPassing: [
            { id: 'marker-timing-vs-audio', verdict: 'FAIL' }, { id: extra.id, verdict: 'HOLD' }], truncated: 0 } }, unlisted: 1 });
        for (const p of PLANTED) assert.ok(!JSON.stringify(v).includes(p), `${dispatch}: planted content leaked`);
        // Control: the same run with every listed row passing has the same legs rule and no diagnosis for those rows.
        const clean = await runHostedCoaching(fixture(dispatch, { [suite]: rows.slice(0, 1) }).args);
        assert.equal('diagnostics' in clean, false);
        assert.deepEqual(v.executedLegs, [dispatch], 'a single-leg suite still counts its own rows');
        assert.equal(v.legs[dispatch], 'FAIL');
        // `plannedChecks` names the same rows by their steps, so it follows the renaming (planned-checks.cjs).
        const { diagnostics, ...rest } = v;
        delete rest.plannedChecks;
        const mapped = rows.filter((r) => r.step !== PLANTED[3]);
        const unnamed = await runHostedCoaching(fixture(dispatch, { [suite]: mapped.map((r) => ({ ...r, step: r.verdict === 'PASS' ? r.step : `unmapped ${r.step.length}` })) }).args);
        const { diagnostics: counted, ...restUnnamed } = unnamed;
        delete restUnnamed.plannedChecks;
        assert.deepEqual(rest, restUnnamed, `${dispatch}: naming a row changes no other field`);
        assert.deepEqual(counted, { byOwner: {}, unlisted: 2 });
        assert.ok(diagnostics);
    }
    // A named row that is not a FAIL leaves the leg exactly where the scorer put it (negative control for a diagnosis that
    // fails, clears or holds a leg): the published outcome is the scorer's own, with and without a diagnosis.
    for (const dispatch of ['J1', 'J3.a', 'J3.b']) {
        const [suite] = Object.keys(DISPATCHES.find((d) => d.id === dispatch).suites);
        for (const verdict of ['HOLD', 'HUMAN', 'NOT RUN', 'FAIL', 'PASS']) {
            const x = fixture(dispatch, { [suite]: [{ step: 'sign-in', verdict: 'PASS' }, { step: 'next Start', verdict }] });
            const scored = scoreDispatch(x.expected, withSettlement(new Map(x.files)), servedSha);
            const v = await runHostedCoaching(x.args);
            assert.deepEqual(v.legs, Object.fromEntries([...scored.legs].map(([id, row]) => [id, row.outcome])), `${dispatch} ${verdict}`);
            assert.equal('diagnostics' in v, verdict !== 'PASS', `${dispatch} ${verdict}: a diagnosis exists only for a non-passing row`);
        }
    }
    // The other Focus suite's exclusive rows are not ids of this dispatch's suite.
    const cross = await runHostedCoaching(fixture('J3.b', { 'focus-points-partial': [{ step: 'Focus Edit cancel keeps the set', verdict: 'FAIL' }] }).args);
    assert.deepEqual(cross.diagnostics, { byOwner: {}, unlisted: 1 });
});

test('the map is well formed: unique ids per suite, owners are the dispatch legs or shared, at most 20 ids per owner', () => {
    const j1 = DISPATCHES.find((d) => d.id === 'J1');
    for (const [suite, map] of ROW_ALLOWLIST) {
        const owner = DISPATCHES.find((d) => Object.hasOwn(d.suites, suite));
        assert.ok(owner && ['J1', 'J3.a', 'J3.b'].includes(owner.id), `${suite} is a J1 or J3 suite`);
        const ids = [...map.values()].map((r) => r.id);
        assert.equal(new Set(ids).size, ids.length, `${suite}: ids are unique`);
        for (const { id, leg } of map.values()) {
            assert.match(id, /^[a-z0-9][a-z0-9-]{0,63}$/);
            assert.ok(leg === SHARED || owner.suites[suite].includes(leg), `${suite}: ${id} owner ${leg} is a leg of that suite`);
        }
    }
    const many = Array.from({ length: 25 }, () => ({ assertion: 'signup', verdict: 'FAIL' }));
    const bound = { dispatchSuites: j1.suites };
    const d = rowDiagnostics([{ suite: 'open-mic-first-session', assertions: many }], bound);
    assert.equal(d.byOwner['J1.a'].notPassing.length, 20);
    assert.equal(d.byOwner['J1.a'].truncated, 5);
    assert.deepEqual(rowDiagnostics([{ suite: 'not-mapped', assertions: [{ assertion: 'signup', verdict: 'FAIL' }] }], bound), { byOwner: {}, unlisted: 0 });
    // Bound to the publishing dispatch: J1's ids are not published under J3.a, and an unbound call publishes nothing.
    const j3 = { dispatchSuites: DISPATCHES.find((x) => x.id === 'J3.a').suites };
    assert.deepEqual(rowDiagnostics([{ suite: 'open-mic-first-session', assertions: many }], j3), { byOwner: {}, unlisted: 0 });
    assert.deepEqual(rowDiagnostics([{ suite: 'open-mic-first-session', assertions: many }]), { byOwner: {}, unlisted: 0 });
});

// Nightly audit Dec 23, pending PM (R2, R3, M1, M2): J1's removed rows have no J1 id. A stale writer that still records one
// is only counted (never named or credited to a J1 leg); each removed row's home keeps its fixed id.
test('J1 removed rows (base_q4, coaching length, character ceiling, reference-vs-product counts) map to no J1 id; their homes do', () => {
    const j1 = { dispatchSuites: DISPATCHES.find((d) => d.id === 'J1').suites };
    const removed = ['base_q4 primary', 'coaching length', 'coaching within the character ceiling',
        ...['um', 'uh', 'ah', 'you_know'].map((k) => `filler count reference vs product (${k})`)];
    const map = ROW_ALLOWLIST.get('open-mic-first-session');
    assert.deepEqual(removed.filter((s) => map.has(s)), []);
    for (const verdict of ['FAIL', 'HOLD']) {
        assert.deepEqual(rowDiagnostics([{ suite: 'open-mic-first-session', assertions: removed.map((assertion) => ({ assertion, verdict })) }], j1),
            { byOwner: {}, unlisted: removed.length });
    }
    const homes = ['coaching visible = saved', 'model identity', 'filler display matches saved (all words)', 'coachable filler headline'];
    const d = rowDiagnostics([{ suite: 'open-mic-first-session', assertions: homes.map((assertion) => ({ assertion, verdict: 'FAIL' })) }], j1);
    assert.equal(d.unlisted, 0);
    // 'model identity' is a shared row; the others are J1.a's.
    assert.deepEqual(Object.values(d.byOwner).flatMap((b) => b.notPassing.map((r) => r.id)).sort(), homes.map((s) => map.get(s).id).sort());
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
    if ((m = /^J1\.d:(.+)$/.exec(step))) return [`'${m[1]}'`];
    return [step];
}
/** A step with an apostrophe is authored either as written (double-quoted) or with the apostrophe escaped (single-quoted). */
const authored = (src, form) => src.includes(form) || (form.includes("'") && src.includes(form.replaceAll("'", "\\'")));
const missingFromSource = (src) => [...ROW_ALLOWLIST, ...ORDINARY_ROW_ALLOWLIST].flatMap(([suite, map]) =>
    [...map.keys()].filter((step) => !authoredForm(step).every((form) => authored(src, form))).map((step) => `${suite}: ${step}`));

test('drift guard: every mapped step is authored by the live journeys', () => {
    assert.deepEqual(missingFromSource(SOURCE), []);
});

test('drift guard negative control: a step the live source no longer authors is reported', () => {
    const without = SOURCE.split('next take stopped, microphone off').join('');
    assert.deepEqual(missingFromSource(without), ['open-mic-first-session', 'focus-points-session', 'focus-points-partial']
        .map((suite) => `${suite}: next take stopped, microphone off`));
    // An ordinary step too: J6's strict rows live only in its own writer.
    const noStrict = SOURCE.split('another device is refused at the app boundary').join('');
    assert.deepEqual(missingFromSource(noStrict), ['one-instance-strict: another device is refused at the app boundary']);
    // And a step authored with an escaped apostrophe is still tied to its source text.
    const noSaved = SOURCE.split("the first browser\\'s take saved once").join('');
    assert.deepEqual(missingFromSource(noSaved), ["one-instance-strict: the first browser's take saved once"]);
});

test('a lone mapped PASS row with verified telemetry never reports a leg as an executed PASS (review finding)', async () => {
    const x = fixture('J1', { 'open-mic-first-session': [{ step: 'next Start', verdict: 'PASS' }] });
    const v = await runHostedCoaching(x.args);
    assert.equal(v.legs['J1.b'], 'PASS', 'precondition: the suite verdict is PASS');
    assert.ok(!v.executedLegs.includes('J1.b'), 'one row must not make J1.b an executed PASS');
});

// Sam, 15 Dec (#9): a malformed request-level count is never classified (no kind is published).
test('a malformed eventless count publishes no telemetry kind', async () => {
    for (const eventlessBodies of [-1, 1.5, '2', null]) {
        const v = await runHostedCoaching(fixture('J3.a', { 'focus-points-session': [{ step: 'telemetry decodable', verdict: 'FAIL', evidence: { events: 0, undecodable: 0, blindBeacons: 0, eventlessBodies } }] }).args);
        assert.deepEqual(v.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'telemetry-decodable', verdict: 'FAIL' }], String(eventlessBodies));
    }
});

// 16 Dec: J1.b, J3.a and J3.b all FAILed `coaching prompt binding` and the differs row in 49570277411 with no published cause.
// Name the enumerated cause only: a fixed kind from the receipt's own fixed reasons or fixed sentences, never a value.
test('publishes only fixed coaching binding and differs failure kinds from observed rows', async () => {
    const run = (dispatch, suite, rows) => runHostedCoaching(fixture(dispatch, { [suite]: rows }).args);
    const GEN = 'a take\'s generation does not match its saved prompt inputs or binding';
    const SAVED = 'a saved take changed or does not match its run-owned identity';
    const REFUSED = 'the run\'s coaching evidence did not satisfy the restricted artifact contract';
    const bindingRow = (detail, evidence) => ({ step: 'coaching prompt binding', verdict: 'FAIL', detail, evidence: { ...evidence, private: PLANTED[1] } });
    const KINDS = [
        [GEN, { firstBinding: 'PASS', firstReason: 'recomputed_from_bound_saved_prompt_inputs', repeatBinding: 'FAIL', repeatReason: 'server_prompt_digest_mismatch' }, 'binding-prompt-digest-mismatch'],
        [GEN, { firstBinding: 'FAIL', firstReason: 'generation_request_or_session_binding_mismatch', repeatBinding: 'PASS', repeatReason: 'recomputed_from_bound_saved_prompt_inputs' }, 'binding-generation-mismatch'],
        [GEN, { firstBinding: 'FAIL', firstReason: 'generation_request_or_session_binding_mismatch', repeatBinding: 'FAIL', repeatReason: 'server_prompt_digest_mismatch' }, 'binding-multiple-violations'],
        [GEN, { firstBinding: 'FAIL', firstReason: 'server_prompt_digest_mismatch', repeatBinding: 'FAIL', repeatReason: 'server_prompt_digest_mismatch' }, 'binding-prompt-digest-mismatch'],
        [SAVED, { reason: 'saved_identity_mismatch' }, 'binding-saved-take-changed'],
        [SAVED, { reason: 'saved_evidence_changed' }, 'binding-saved-take-changed'],
        [REFUSED, { refusal: 'firstTake.promptBinding: refused by the artifact contract', code: 'artifact_write_refused' }, 'binding-artifact-refused'],
        [REFUSED, { refusal: 'artifact_write_refused', code: 'artifact_write_refused' }, 'binding-artifact-refused'],
    ];
    // The correct journeys: J3.a (Focus) and J1.b (Open Mic) both own this row.
    for (const [dispatch, suite, owner] of [['J3.a', 'focus-points-session', 'J3.a'], ['J1', 'open-mic-first-session', 'J1.b']]) {
        for (const [detail, evidence, kind] of KINDS) {
            const v = await run(dispatch, suite, [bindingRow(detail, evidence)]);
            assert.deepEqual(v.diagnostics.byOwner[owner].notPassing, [{ id: 'coaching-prompt-binding', verdict: 'FAIL', kind }], owner + ' ' + kind);
            assert.doesNotMatch(JSON.stringify(v), /PLANTED|planted|recomputed_from|_mismatch|refused by|artifact_write/);
        }
    }
    // Negatives, each publishing the row id alone: an unlisted reason, a planted nonempty refusal or reason under the right
    // sentence, a reason under the wrong sentence, a planted sentence, a non-string refusal, and no evidence at all.
    for (const [detail, evidence] of [
        [GEN, { firstBinding: 'FAIL', firstReason: 'some_new_reason' }],
        [REFUSED, { refusal: PLANTED[0] }], [REFUSED, { refusal: PLANTED[2] }], [REFUSED, { refusal: 42 }],
        // Sam, 16 Dec: a well-shaped but unrelated refusal sentence, or the code value carried only as text, names no cause.
        [REFUSED, { refusal: 'firstTake.promptBinding: an unrelated message' }], [REFUSED, { refusal: 'artifact_write_refused' }],
        [REFUSED, { code: PLANTED[0] }], [REFUSED, { code: 'artifact_write_refused_x' }], [GEN, { code: 'artifact_write_refused' }],
        [SAVED, { reason: PLANTED[0] }], [SAVED, { reason: 'saved_identity_mismatch_extra' }],
        [REFUSED, { reason: 'saved_identity_mismatch' }], [GEN, { refusal: 'artifact_write_refused' }], [SAVED, { firstBinding: 'FAIL', firstReason: 'server_prompt_digest_mismatch' }],
        [PLANTED[0], { firstBinding: 'FAIL', firstReason: 'server_prompt_digest_mismatch' }], [GEN, {}],
    ]) {
        const v = await run('J3.a', 'focus-points-session', [bindingRow(detail, evidence)]);
        assert.deepEqual(v.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'coaching-prompt-binding', verdict: 'FAIL' }], JSON.stringify(evidence));
    }
    const SENTENCES = [
        ['a saved take changed or does not match its run-owned identity', 'differs-saved-take-changed'],
        ['a captured take failed its saved-input generation binding', 'differs-binding-fail'],
        ['captured coaching failed the saved-pair or take-identity contract', 'differs-artifact-refused'],
        ['two takes with different saved evidence received the identical coaching pair', 'differs-identical-coaching'],
    ];
    for (const [detail, kind] of SENTENCES) {
        const focus = await run('J3.a', 'focus-points-session', [{ step: 'Focus coaching differs between takes', verdict: 'FAIL', detail,
            evidence: { firstWitness: 'take', repeatWitness: 'take', private: PLANTED[1] } }]);
        assert.deepEqual(focus.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'focus-coaching-differs-between-takes', verdict: 'FAIL', kind }]);
        const open = await run('J1', 'open-mic-first-session', [{ step: 'coaching differs between takes', verdict: 'FAIL', detail,
            evidence: { leg: 'J1.b', bothPairsSaved: true, evidenceDiffers: true } }]);
        assert.deepEqual(open.diagnostics.byOwner['J1.b'].notPassing, [{ id: 'coaching-differs-between-takes', verdict: 'FAIL', kind }]);
        assert.doesNotMatch(JSON.stringify(focus) + JSON.stringify(open), /PLANTED|planted|run-owned identity|identical coaching pair/);
    }
    // A HOLD, an unknown sentence, or a sentence with extra text names no kind.
    for (const [verdict, detail] of [['HOLD', SENTENCES[3][0]], ['FAIL', PLANTED[0]], ['FAIL', SENTENCES[3][0] + ' ' + PLANTED[0]]]) {
        const d = await run('J3.a', 'focus-points-session', [{ step: 'Focus coaching differs between takes', verdict, detail }]);
        assert.deepEqual(d.diagnostics.byOwner['J3.a'].notPassing, [{ id: 'focus-coaching-differs-between-takes', verdict,
            ...(verdict === 'HOLD' ? { holdCodes: ['reason-unlisted'] } : {}) }]);
    }
    // Wrong rows: a binding sentence and evidence on a differs row, a differs sentence on the binding row, and either on another
    // mapped row, name no kind.
    const wrong = await run('J3.a', 'focus-points-session', [
        { step: 'Focus coaching differs between takes', verdict: 'FAIL', detail: GEN, evidence: KINDS[0][1] },
        { step: 'coaching prompt binding', verdict: 'FAIL', detail: SENTENCES[3][0], evidence: { firstWitness: 'take' } },
        { step: 'telemetry decodable', verdict: 'FAIL', detail: SENTENCES[3][0], evidence: KINDS[0][1] },
    ]);
    assert.deepEqual(wrong.diagnostics.byOwner['J3.a'].notPassing, [
        { id: 'focus-coaching-differs-between-takes', verdict: 'FAIL' }, { id: 'coaching-prompt-binding', verdict: 'FAIL' },
        { id: 'telemetry-decodable', verdict: 'FAIL' },
    ]);
    // A forged kind on an assertion is never published: only the allowlist's own kinds for that id.
    const forged = rowDiagnostics([{ suite: 'focus-points-session', assertions: [
        { assertion: 'coaching prompt binding', verdict: 'FAIL', failureKind: 'differs-identical-coaching' },
        { assertion: 'Focus coaching differs between takes', verdict: 'FAIL', failureKind: 'binding-prompt-digest-mismatch' },
        { assertion: 'coaching prompt binding', verdict: 'FAIL', failureKind: PLANTED[0] },
    ] }], { dispatchSuites: { 'focus-points-session': ['J3.a'] } });
    assert.deepEqual(forged.byOwner['J3.a'].notPassing, [
        { id: 'coaching-prompt-binding', verdict: 'FAIL' }, { id: 'focus-coaching-differs-between-takes', verdict: 'FAIL' },
        { id: 'coaching-prompt-binding', verdict: 'FAIL' },
    ]);
});

test('a published coaching kind changes nothing else: legs, cleanup, reason and next-leg decision are identical', async () => {
    const pairs = [
        ['J3.a', 'focus-points-session', { step: 'coaching prompt binding', verdict: 'FAIL', detail: 'a take\'s generation does not match its saved prompt inputs or binding' },
            { firstBinding: 'FAIL', firstReason: 'server_prompt_digest_mismatch', repeatBinding: 'PASS', repeatReason: 'recomputed_from_bound_saved_prompt_inputs' }],
        ['J1', 'open-mic-first-session', { step: 'coaching differs between takes', verdict: 'FAIL', detail: 'two takes with different saved evidence received the identical coaching pair' },
            { leg: 'J1.b', bothPairsSaved: true, evidenceDiffers: true }],
    ];
    for (const [dispatch, suite, row, evidence] of pairs) {
        const named = await runHostedCoaching(fixture(dispatch, { [suite]: [{ ...row, evidence }] }).args);
        const bare = await runHostedCoaching(fixture(dispatch, { [suite]: [{ ...row, detail: PLANTED[0], evidence }] }).args);
        assert.ok(JSON.stringify(named.diagnostics).includes('"kind"'), 'the named run publishes a kind');
        assert.ok(!JSON.stringify(bare.diagnostics).includes('"kind"'), 'the bare run publishes none');
        const strip = (v) => JSON.parse(JSON.stringify({ ...v, diagnostics: undefined }));
        assert.deepEqual(strip(named), strip(bare), dispatch + ': only diagnostics differ');
    }
});

test('drift guard: every mapped coaching sentence and reason is still authored verbatim by the live helpers', () => {
    const root = path.resolve(__dirname, '../../../..');
    const live = ['rwtCoachingCollector.ts', 'rwtCoachingConsistency.ts', 'rwtCoachingEvidence.ts']
        .map(f => fs.readFileSync(path.join(root, 'tests/live/helpers', f), 'utf8')).join('\n');
    for (const text of ['a saved take changed or does not match its run-owned identity', 'a captured take failed its saved-input generation binding',
        'captured coaching failed the saved-pair or take-identity contract', 'two takes with different saved evidence received the identical coaching pair',
        "'generation_request_or_session_binding_mismatch'", "'server_prompt_digest_mismatch'", "'saved_identity_mismatch'", "'saved_evidence_changed'",
        "the run\\'s coaching evidence did not satisfy the restricted artifact contract", "a take\\'s generation does not match its saved prompt inputs or binding",
        "code: 'artifact_write_refused'"])
        assert.ok(live.includes(text), text);
    assert.ok(!live.includes('PLANTED-DETAIL-7f3a'), 'negative control: an unauthored text is absent');
});

test('PO 12-20: a held J1 check publishes only its fixed reason codes, and never changes a verdict', async () => {
    const suite = 'open-mic-first-session';
    const { HOLD_CODES } = require('../hold-codes.cjs');
    const published = async (rows, dispatch = 'J1', name = suite) => {
        const v = await runHostedCoaching(fixture(dispatch, { [name]: rows }).args);
        assert.doesNotMatch(JSON.stringify(v), /PLANTED/);
        return { v, codes: Object.values(v.diagnostics.byOwner).flatMap(o => o.notPassing).map(r => r.holdCodes) };
    };
    const binding = 'coaching prompt binding', differ = 'coaching differs between takes', numeric = 'saved and displayed comparison numbers match';
    const interrupted = 'interrupted take coaching saved and shown in its saved review', line = '"From this session" evidence';
    for (const [step, evidence, codes, detail] of [
        [binding, { take: 'repeat', reason: 'saved_take_not_witnessed' }, ['repeat:saved_take_not_witnessed']],
        [binding, { reason: 'collector_synthetic_only' }, ['collector_synthetic_only']],
        [binding, { firstBinding: 'PASS', firstReason: 'recomputed_from_bound_saved_prompt_inputs', repeatBinding: 'HOLD',
            repeatReason: 'generation_receipt_shape_unavailable' }, ['repeat:generation_receipt_shape_unavailable']],
        [binding, { take: PLANTED[0], reason: PLANTED[2] }, ['reason-unlisted']],
        [differ, undefined, ['two-saved-pairs-needed'], 'two saved coaching pairs are needed to compare'],
        [differ, { reason: PLANTED[1] }, ['reason-unlisted'], PLANTED[0]],
        [interrupted, { timingClaim: 'HOLD', timingReason: 'not-saved-in-window', visibleClaim: 'HOLD', visibleReason: 'pair-not-saved' },
            ['timing:not-saved-in-window', 'visible:pair-not-saved']],
        [interrupted, { timingClaim: 'PASS', timingReason: PLANTED[0], visibleClaim: 'HOLD', visibleReason: 'identity-unread' }, ['visible:identity-unread']],
        [numeric, { reason: 'linked-attempt-unavailable', repeatEligibility: 'ineligible', repeatExclusions: `too_short,${PLANTED[0]}` },
            ['linked-attempt-unavailable', 'repeat:ineligible', 'repeat-excluded:too_short', 'reason-unlisted']],
        [line, { evidenceShown: false, evidenceMatches: false, savedSignal: 'saved-signal-none' }, ['saved-signal-none']],
        [line, { evidenceShown: false }, ['reason-unlisted']],
    ]) {
        const { v, codes: got } = await published([{ step, verdict: 'HOLD', detail: detail ?? PLANTED[0], ...(evidence ? { evidence } : {}) }]);
        assert.deepEqual(got, [codes], step);
        assert.ok(codes.every(c => HOLD_CODES.has(c)));
        assert.equal(v.legs['J1.b'], 'HOLD');
    }
    // No codes: a FAIL, a duplicated row, an unrelated held check, and the same check in another suite.
    const held = { step: differ, verdict: 'HOLD', detail: 'two saved coaching pairs are needed to compare' };
    assert.deepEqual((await published([{ ...held, verdict: 'FAIL' }])).codes, [undefined]);
    assert.deepEqual((await published([held, held])).codes, [undefined, undefined]);
    assert.deepEqual((await published([{ ...held, step: 'short-stop-no-save' }])).codes, [undefined]);
    // The J3 checks name their reasons the same way.
    const focus = 'Focus coaching differs between takes';
    for (const [dispatch, name] of [['J3.a', 'focus-points-session'], ['J3.b', 'focus-points-partial']]) for (const [step, detail, evidence, codes] of [
        [binding, PLANTED[0], { take: 'first', reason: 'saved_evidence_read_timeout' }, ['first:saved_evidence_read_timeout']],
        [focus, 'no coaching witness was captured for the takes', { firstWitness: 'none' }, ['no-coaching-witness']],
        [focus, 'two saved coaching pairs are needed to compare', { firstWitness: 'take', repeatWitness: 'hold:no_successful_generation_observed' },
            ['two-saved-pairs-needed', 'repeat:no_successful_generation_observed']],
        [focus, PLANTED[0], { firstWitness: `hold:${PLANTED[1]}` }, ['reason-unlisted']],
    ]) assert.deepEqual((await published([{ step, verdict: 'HOLD', detail, evidence }], dispatch, name)).codes, [codes], `${dispatch} ${step}`);
    // Both compare their linked repeat's numbers and name why they were not proven.
    for (const [dispatch, name, codes] of [['J3.a', 'focus-points-session', [['not-observed']]], ['J3.b', 'focus-points-partial', [['not-observed']]]])
        assert.deepEqual((await published([{ step: numeric, verdict: 'HOLD', detail: PLANTED[0], evidence: { reason: 'not-observed' } }], dispatch, name)).codes, codes, `${dispatch} ${numeric}`);
    // The telemetry check is settled by the readback, so its reasons come from that verdict file and never from the receipt.
    const { observedHoldCodes } = require('../hold-codes.cjs');
    const telemetry = { step: 'journey telemetry received', verdict: 'HOLD', detail: PLANTED[0], evidence: { reason: PLANTED[1] } };
    const codesFor = readback => observedHoldCodes(telemetry, [telemetry], 'focus-points-session', readback);
    assert.deepEqual(codesFor(null), ['readback-result-missing']);
    assert.deepEqual(codesFor({ journeys: [{ verdict: 'HOLD', cause: 'readback-events-missing' }, { verdict: 'HOLD', cause: PLANTED[0] }, { verdict: 'QUALIFIED', cause: PLANTED[2] }],
        missingBindings: [PLANTED[1]] }), ['readback-binding-missing', 'readback-events-missing', 'reason-unlisted']);
    assert.equal(observedHoldCodes({ ...telemetry, verdict: 'FAIL' }, [telemetry], 'focus-points-session', null), null);
    // A planted code on the row itself is dropped at publication.
    const diag = rowDiagnostics({ [suite]: { rows: [{ step: differ, verdict: 'HOLD', holdCodes: [PLANTED[0]] }] } });
    assert.doesNotMatch(JSON.stringify(diag), /PLANTED|holdCodes/);
});

test('every hold code is a literal its producer still writes, and every HOLD those producers write has a code', () => {
    const { HOLD_CODES, UNLISTED } = require('../hold-codes.cjs');
    const read = f => fs.readFileSync(path.join(__dirname, '../../../../', f), 'utf8');
    const helpers = ['rwtCoachingCollector', 'rwtCoachingEvidence', 'rwtCoachingConsistency', 'rwtInterruptedTakeClaims', 'rwtNumericActive', 'rwtHarnessParity', 'rwtJourney', 'rwtFocusTakesDiffer', 'rwtCoachingOff', 'rwtRetentionSuccession']
        .map(f => read(`tests/live/helpers/${f}.ts`));
    const spec = read('tests/live/rwt-open-mic-first-session.live.spec.ts');
    const all = [...helpers, spec, read('tools/cloud-test/progress-numeric/progress-numeric.cjs')].join('\n');
    // The sentences those producers write for a held comparison, word for word.
    const { DIFFERS } = require('../hold-codes.cjs');
    const unescaped = all.replace(/\\'/g, "'");
    assert.deepEqual([...DIFFERS.keys()].filter(text => !unescaped.includes(`'${text}'`)), []);
    // The watchdog's codes are checked against their own producer in ordinary-row-diagnostics.test.cjs.
    const bare = [...new Set([...HOLD_CODES].filter(c => !/^watchdog(?:-page)?:/.test(c)).map(c => c.replace(/^(?:first|repeat|timing|visible|repeat-excluded|scripted):/, '')))];
    const derived = /^(?:saved_inputs_|repeat-behaviour-change-unproven|two-saved-pairs-needed|saved-evidence-did-not-differ|take-binding-unproven|coaching-step-did-not-settle|later-sends-withheld|coaching-provider-unavailable|two-saved-takes-needed|repeat-not-a-distinct-take|no-coaching-witness|readback-)/;
    assert.deepEqual(bare.filter(c => c !== UNLISTED && !derived.test(c) && !all.includes(`'${c}'`)), []);
    // The other direction, from the producers' own HOLD literals.
    const holds = [...helpers[3].matchAll(/(?:hold\(|'HOLD', (?:c\.kind === 'inconsistent' \? )?|last = )'([a-z-]+)'/g), ...helpers[4].matchAll(/answer\('NOT RUN', '([a-z-]+)'/g),
        ...helpers[0].matchAll(/hold: '([a-z_]+)'/g)].map(m => m[1]);
    assert.ok(holds.length > 25);
    assert.deepEqual([...new Set(holds)].filter(c => !bare.includes(c)), []);
});

// Layout A (PO 12-22): the budget row's Claude guard publishes its closed code, and only under its producer's own sentence.
test('publishes the Claude guard code from the coaching request budget row, and nothing for its other FAIL causes', async () => {
    const run = (rows) => runHostedCoaching(fixture('J3.a', { 'focus-points-session': rows }).args);
    const budgetRow = (detail, claudeReason) => ({ step: 'coaching request budget', verdict: 'FAIL', detail,
        evidence: { claudeReason, claudeAnswers: 1, private: PLANTED[1] } });
    const owner = (v) => Object.values(v.diagnostics.byOwner).flatMap(o => o.notPassing).filter(x => x.id === 'coaching-request-budget');
    for (const kind of ['claude-answer-without-grant', 'claude-answers-over-cap']) {
        const v = await run([budgetRow(`${kind}: Claude answered coaching`, kind)]);
        assert.deepEqual(owner(v), [{ id: 'coaching-request-budget', verdict: 'FAIL', kind }], kind);
        assert.doesNotMatch(JSON.stringify(v), /PLANTED|planted|Claude answered/);
    }
    for (const [detail, reason] of [
        ['the scenario exceeded its coaching request budget', 'none'],
        ['the scenario exceeded its coaching request budget', 'claude-answer-without-grant'],
        ['claude-answers-over-cap: Claude answered coaching', 'claude-answer-without-grant'],
        ['claude-answer-without-grant: x', PLANTED[0]],
        [PLANTED[0], 'claude-answer-without-grant'],
    ]) assert.deepEqual(owner(await run([budgetRow(detail, reason)])), [{ id: 'coaching-request-budget', verdict: 'FAIL' }], detail + ' ' + reason);
});

// PO 2026-12-22 (evidence only): the repeated take's one closed Stop/hold code (rwtSaveHold.ts repeatStopFailure) is published
// for its FAIL row; any other value, a PASS row or a HOLD row publishes no kind, and no row's verdict moves.
test('publishes the repeated take\'s closed Stop/hold code, and nothing else', async () => {
    const { REPEAT_STOP_KINDS } = require('../regression-run.cjs');
    const run = (rows) => runHostedCoaching(fixture('J1', { 'open-mic-first-session': rows }).args);
    const stopRow = (verdict, stopFailure) => ({ step: 'repeated take stopped, microphone off', verdict, detail: PLANTED[0],
        evidence: { stopped: true, liveTracksAfterStop: 0, saveHeldMs: 51000, saveHoldOk: false, stopFailure, private: PLANTED[1] } });
    const owner = (v) => Object.values(v.diagnostics?.byOwner ?? {}).flatMap(o => o.notPassing).filter(x => x.id === 'repeat-take-stopped');
    assert.equal(REPEAT_STOP_KINDS.size, 10);
    for (const kind of REPEAT_STOP_KINDS) {
        const v = await run([stopRow('FAIL', kind)]);
        assert.deepEqual(owner(v), [{ id: 'repeat-take-stopped', verdict: 'FAIL', kind }], kind);
        assert.doesNotMatch(JSON.stringify(v), /PLANTED|planted/);
        const bare = await run([stopRow('FAIL', undefined)]);
        assert.deepEqual(v.legs, bare.legs, `${kind}: the code never moves a verdict`);
        assert.deepEqual(v.executedLegs, bare.executedLegs);
    }
    for (const value of ['none', 'free text', PLANTED[0], undefined, 3])
        assert.deepEqual(owner(await run([stopRow('FAIL', value)])), [{ id: 'repeat-take-stopped', verdict: 'FAIL' }], String(value));
    assert.deepEqual(owner(await run([stopRow('HOLD', 'hold-replaced')])), [{ id: 'repeat-take-stopped', verdict: 'HOLD' }]);
    assert.deepEqual(owner(await run([stopRow('PASS', 'none')])), []);
});

test('PO 2026-12-25: J3.a and J3.b publish the speech pass and green-mark times on every verdict; anything malformed publishes none', async () => {
    const step = 'marker timing vs audio';
    const good = { liveDecodesCompleted: 11, liveDecodeMedianMs: 3300, liveDecodeMaxMs: 8400, reactionMs: '1:5900-6000,2:-300-120,4:not-observed-within-20s' };
    const published = { passes: 11, medianMs: 3300, maxMs: 8400,
        points: [{ point: 1, fromMs: 5900, toMs: 6000 }, { point: 2, fromMs: -300, toMs: 120 }, { point: 4, code: 'not-observed-within-20s' }] };
    const run = (leg, suite, verdict, evidence, extra = []) => runHostedCoaching(fixture(leg, { [suite]: [{ step, verdict, evidence }, ...extra] }).args);
    for (const [leg, suite] of [['J3.a', 'focus-points-session'], ['J3.b', 'focus-points-partial']]) {
        for (const verdict of ['PASS', 'FAIL', 'HOLD']) {
            const d = await run(leg, suite, verdict, good);
            assert.deepEqual(d.diagnostics.byOwner[leg].markerTiming, published, `${leg} ${verdict}`);
            assert.equal(d.diagnostics.byOwner[leg].notPassing.length, verdict === 'PASS' ? 0 : 1);
        }
    }
    // Nothing but the known numbers is ever copied, and one bad part drops them all; the verdict is untouched.
    const planted = await run('J3.a', 'focus-points-session', 'PASS', { ...good, stepsMs: PLANTED[0], transcript: PLANTED[0] });
    assert.deepEqual(planted.diagnostics.byOwner['J3.a'].markerTiming, published);
    for (const bad of [{ liveDecodesCompleted: 1.5 }, { liveDecodesCompleted: 5000 }, { liveDecodeMedianMs: null }, { liveDecodeMaxMs: 100 }, { liveDecodesCompleted: 0 },
        { reactionMs: undefined }, { reactionMs: 'none' }, { reactionMs: `1:5900-6000,${PLANTED[0]}` }, { reactionMs: '1:6000-5900' }, { reactionMs: '2:1-2,1:1-2' },
        { reactionMs: '5:1-2' }, { reactionMs: '1:not-observed-today' }, { reactionMs: '1:999999-999999' }]) {
        const d = await run('J3.a', 'focus-points-session', 'FAIL', { ...good, ...bad });
        assert.equal('markerTiming' in d.diagnostics.byOwner['J3.a'], false, JSON.stringify(bad));
        assert.equal(d.legs['J3.a'], 'FAIL');
    }
    const twice = await run('J3.a', 'focus-points-session', 'FAIL', good, [{ step, verdict: 'FAIL', evidence: good }]);
    assert.equal('markerTiming' in twice.diagnostics.byOwner['J3.a'], false);
    // Read back: exactly what the writer makes, for its own leg only.
    const bound = { allowlist: ROW_ALLOWLIST, dispatchSuites: { 'focus-points-session': ['J3.a'] } };
    const of = (owner, timing) => ({ byOwner: { [owner]: { notPassing: [], truncated: 0, markerTiming: timing } }, unlisted: 0 });
    assert.ok(readDiagnostics(of('J3.a', published), bound));
    for (const bad of [of('J3.b', published), of('J3.a', { ...published, note: PLANTED[0] }), of('J3.a', { ...published, points: [{ ...published.points[0], text: 'x' }] }), of('J3.a', null)])
        assert.equal(readDiagnostics(bad, bound), null);
    // Short of room: the times outlive the causes; when even they do not fit, the disposition counts what it left out.
    const { withEvidence } = require('../disposition-room.cjs');
    const full = of('J3.a', published);
    full.byOwner['J3.a'].notPassing = [{ id: 'marker-timing-vs-audio', verdict: 'FAIL', kind: 'marker-late', latePoints: [{ point: 1, band: 'under-1s' }] }];
    const forms = [full, bareDiagnostics(full, true), bareDiagnostics(full)];
    const size = (d) => Buffer.byteLength(JSON.stringify({ pad: '', diagnostics: d, evidenceLeftOut: 9 })) + 1;
    const squeeze = (d) => withEvidence({ pad: 'x'.repeat(7800 - size(d)) }, { diagnostics: forms });
    assert.equal(squeeze(forms[0]).evidenceLeftOut, undefined);
    assert.deepEqual([squeeze(forms[1]).diagnostics.byOwner['J3.a'].markerTiming, squeeze(forms[1]).evidenceLeftOut], [published, 1]);
    assert.deepEqual(['markerTiming' in squeeze(forms[2]).diagnostics.byOwner['J3.a'], squeeze(forms[2]).evidenceLeftOut], [false, 1]);
});

test('J3.b publishes what its coaching was measured as on every verdict, a PASS included, and it decides nothing', async () => {
    const step = 'Focus coaching helps cover the chosen points', suite = 'focus-points-partial', id = 'focus-coaching-helps-cover-the-chosen-points';
    const weak = { openPoints: 2, pointsAddressed: 0, openPointReview: 'not_addressed', factsWell: 'PASS', factsNext: 'PASS', omissionVerdict: 'PASS',
        groundingWell: 'FAIL', groundingWellReason: 'not_about_this_speech', unsupportedDetailWords: 1, spokenWordsWell: 0, groundingNext: 'PASS', groundingNextReason: 'grounded',
        bestPhrase: 'well', scores: PLANTED[0], transcript: PLANTED[0] };
    const quality = { openPoint: 'not_addressed', openPoints: 2, pointsAddressed: 0, wellFacts: 'PASS', nextFacts: 'PASS', well: 'not_about_this_speech', next: 'grounded', unsaidDetailWords: 1, spokenWords: 0 };
    const run = (verdict, evidence, extra = []) => runHostedCoaching(fixture('J3.b', { [suite]: [{ step, verdict, detail: PLANTED[1], evidence }, ...extra] }).args);
    // Weak advice: the leg passes, and the uploaded result still says so.
    const passed = await run('PASS', weak);
    assert.equal(passed.legs['J3.b'], 'PASS');
    assert.deepEqual(passed.diagnostics.byOwner['J3.b'], { notPassing: [], truncated: 0, coachingQuality: quality });
    for (const p of PLANTED) assert.ok(!JSON.stringify(passed).includes(p.split(/[ "@]/)[0]));
    // A wrong statement still fails, with its cause, beside the same measurements.
    const wrong = await run('FAIL', { ...weak, factsWell: 'FAIL', groundingWellReason: 'contradicted_by_transcript' });
    assert.equal(wrong.legs['J3.b'], 'FAIL');
    assert.deepEqual(wrong.diagnostics.byOwner['J3.b'].coachingQuality, { ...quality, wellFacts: 'FAIL', well: 'contradicted_by_transcript' });
    assert.ok(wrong.diagnostics.byOwner['J3.b'].notPassing[0].codes.includes('well-grounding:contradicted_by_transcript'));
    // Ordinary words the check cannot match to the speech are their own code: a known limit of the check, never a proven falsehood.
    const well = async (verdict, over) => { const q = (await run(verdict, { ...weak, ...over })).diagnostics.byOwner['J3.b'].coachingQuality; return [q.wellFacts, q.well]; };
    assert.deepEqual(await well('PASS', { groundingWellReason: 'unsupported_detail' }), ['PASS', 'ordinary_detail_not_matched']);
    assert.deepEqual(await well('PASS', { groundingWellReason: 'ordinary_words_for_review' }), ['PASS', 'ordinary_words_for_review']);
    assert.deepEqual(await well('HOLD', { factsWell: 'HOLD', groundingWellReason: 'unsupported_detail' }), ['HOLD', 'name_or_number_not_in_speech']);
    // A forbidden claim is numbered in the rubric; the number is not published. A count is capped, and an unread one is left out.
    const claim = (await run('FAIL', { ...weak, factsWell: 'FAIL', groundingWellReason: 'unsupported_well_3', unsupportedDetailWords: 40, spokenWordsWell: null })).diagnostics.byOwner['J3.b'].coachingQuality;
    assert.deepEqual([claim.well, claim.unsaidDetailWords, 'spokenWords' in claim], ['unsupported_claim', 9, false]);
    // Anything outside the lists publishes none of it, and never moves the verdict.
    for (const bad of [{ openPointReview: PLANTED[0] }, { openPointReview: undefined }, { groundingWellReason: PLANTED[0] }, { groundingNextReason: 4111 }, { openPoints: -1 }, { pointsAddressed: 1.5 }, { unsupportedDetailWords: PLANTED[0] }]) {
        const d = await run('PASS', { ...weak, ...bad });
        assert.deepEqual([d.diagnostics, d.legs['J3.b']], [undefined, 'PASS'], JSON.stringify(bad));
    }
    const twice = await run('PASS', weak, [{ step, verdict: 'PASS', evidence: weak }]);
    assert.equal(twice.diagnostics, undefined, 'a row recorded twice is not evidence');
    // Another leg never carries it, and the reader takes back only what the writer makes.
    const j3a = await runHostedCoaching(fixture('J3.a', { 'focus-points-session': [{ step, verdict: 'PASS', evidence: weak }] }).args);
    assert.equal(j3a.diagnostics, undefined);
    const bound = { allowlist: ROW_ALLOWLIST, dispatchSuites: { [suite]: ['J3.b'] } };
    const of = (owner, value) => ({ byOwner: { [owner]: { notPassing: [], truncated: 0, coachingQuality: value } }, unlisted: 0 });
    assert.deepEqual(readDiagnostics(of('J3.b', quality), bound), of('J3.b', quality));
    for (const bad of [of('J3.a', quality), of('J3.b', null), of('J3.b', { ...quality, note: PLANTED[0] }), of('J3.b', { ...quality, well: PLANTED[0] }), of('J3.b', { ...quality, openPoints: 40 })])
        assert.equal(readDiagnostics(bad, bound), null, JSON.stringify(bad));
    // Short of room, it stays with the times and goes only in the shortest form.
    assert.deepEqual([bareDiagnostics(of('J3.b', quality), true), bareDiagnostics(of('J3.b', quality))], [of('J3.b', quality), { byOwner: { 'J3.b': { notPassing: [], truncated: 0 } }, unlisted: 0 }]);
    assert.equal(ROW_ALLOWLIST.get(suite).get(step).id, id);
});

const { MARK, QUALITY_ROWS } = require('../quality-findings.cjs');
const review = (found) => `a coaching response was received; ${MARK}${found}`;
test('all four coaching legs keep what the quality checks found on a passing row, as fixed codes, and the leg still passes', async () => {
    const own = async (dispatch, suite, rows) => runHostedCoaching(fixture(dispatch, { [suite]: rows.map((r) => ({ verdict: 'PASS', ...r })) }).args);
    const j1 = await own('J1', 'open-mic-first-session', [
        { step: 'coaching phrases distinct', detail: review('both headings show the same phrase') },
        { step: 'coaching consistent with saved fillers', detail: review('the advice is to cut fillers, but the saved take has none'), evidence: { savedCoachable: 0, nextStepRule: 'filler-next-step' } },
        { step: 'coaching invents no name or number', detail: review('the coaching states a name, number or quote this take does not contain'), evidence: { leg: 'J1.a', inventedWell: 'number,name', inventedNext: 'none' } },
        { step: 'coaching differs between takes', detail: `each take received its own response; ${MARK}the two responses are the same`, evidence: { leg: 'J1.b', scripted: 'pairs-identical', nextStepRule: 'speed-up-for-fast-take' } },
        { step: 'repeat coaching invents no name or number', detail: review('the saved transcript and measurements were not read'), evidence: { leg: 'J1.b', reason: 'saved_inputs_unavailable' } },
    ]);
    assert.deepEqual([j1.legs['J1.a'], j1.legs['J1.b']], ['PASS', 'PASS']);
    assert.deepEqual(j1.diagnostics.byOwner['J1.a'], { notPassing: [], truncated: 0, qualityFindings: [
        { id: 'coaching-distinct', codes: ['same-phrase-twice'] },
        { id: 'coaching-filler-consistent', codes: ['filler-advice-without-fillers', 'filler-next-step'] },
        { id: 'coaching-invents-nothing', codes: ['well:number', 'well:name'] }] });
    assert.deepEqual(j1.diagnostics.byOwner['J1.b'].qualityFindings, [
        { id: 'coaching-differs-between-takes', codes: ['identical-coaching', 'speed-up-for-fast-take'] },
        { id: 'repeat-coaching-invents-nothing', codes: ['saved_inputs_unavailable'] }]);
    for (const [leg, suite] of [['J3.a', 'focus-points-session'], ['J3.b', 'focus-points-partial']]) {
        const d = await own(leg, suite, [
            { step: 'Focus coaching makes no omission claim', detail: review('the advice asserts an omission (past_claim); the matcher cannot know a point was missed'), evidence: { form: 'past_claim' } },
            { step: 'Focus coaching refers to an open point', detail: review('the advice names no open point by its words; the human check decides') },
            { step: 'Focus coaching differs between takes', detail: review('two takes with different saved evidence received the identical coaching pair') },
        ]);
        assert.equal(d.legs[leg], 'PASS');
        assert.deepEqual(d.diagnostics.byOwner[leg].qualityFindings.map((r) => r.codes[0]), ['past_claim', 'names-no-open-point', 'identical-coaching']);
        assert.deepEqual(readDiagnostics(d.diagnostics, { allowlist: ROW_ALLOWLIST, dispatchSuites: { [suite]: [leg] } }), d.diagnostics);
    }
    const unscored = await own('J3.b', 'focus-points-partial', [{ step: 'Focus coaching helps cover the chosen points', detail: review('the served meaning model could not score the advice'), evidence: { reason: 'judge_step_timeout' } }]);
    assert.deepEqual(unscored.diagnostics.byOwner['J3.b'].qualityFindings, [{ id: 'focus-coaching-helps-cover-the-chosen-points', codes: ['judge_step_timeout'] }]);
});

test('CONTROL: a finding is never text, never silent, and never moves a verdict', async () => {
    const suite = 'open-mic-first-session', step = 'coaching invents no name or number';
    const run = async (r, more = []) => runHostedCoaching(fixture('J1', { [suite]: [{ step, verdict: 'PASS', ...r }, ...more] }).args);
    // An unknown value or an unknown sentence is named as unlisted, and nothing of it is copied.
    const planted = await run({ detail: review(PLANTED[2]), evidence: { inventedWell: PLANTED[0], inventedNext: 'none' } }, [{ step: 'coaching phrases distinct', verdict: 'PASS', detail: review(PLANTED[1]) }]);
    assert.deepEqual(planted.diagnostics.byOwner['J1.a'].qualityFindings, [{ id: 'coaching-invents-nothing', codes: ['code-unlisted'] }, { id: 'coaching-distinct', codes: ['code-unlisted'] }]);
    for (const p of PLANTED) assert.ok(!JSON.stringify(planted).includes(p.split(/[ "@]/)[0]));
    // A clean PASS, a row recorded twice, and another row that borrows the words publish none.
    const evidence = { inventedWell: 'name', inventedNext: 'none' };
    assert.equal((await run({ detail: 'no unsupported name, number or quote was detected in the coaching', evidence })).diagnostics, undefined);
    assert.equal((await run({ detail: review('x'), evidence }, [{ step, verdict: 'PASS', detail: review('x'), evidence }])).diagnostics, undefined);
    assert.equal((await runHostedCoaching(fixture('J1', { [suite]: [{ step: 'coaching rendered', verdict: 'PASS', detail: review('x'), evidence }] }).args)).diagnostics, undefined);
    // The comparing rows say that they compared and found no repeat; not comparable is its own code; a row that proves neither says nothing.
    const compared = async (dispatch, own, r) => (await runHostedCoaching(fixture(dispatch, { [own]: [{ verdict: 'PASS', ...r }] }).args)).diagnostics?.byOwner[dispatch === 'J1' ? 'J1.b' : dispatch].qualityFindings[0].codes;
    const [mine, theirs] = ['coaching differs between takes', 'Focus coaching differs between takes'];
    assert.deepEqual(await compared('J1', suite, { step: mine, detail: 'each differs', evidence: { scripted: 'pace-change-proven', nextStepRule: 'next-step-consistent' } }), ['compared-no-repeat']);
    assert.deepEqual(await compared('J3.a', 'focus-points-session', { step: theirs, detail: 'the two takes received different coaching' }), ['compared-no-repeat']);
    assert.deepEqual(await compared('J3.b', 'focus-points-partial', { step: theirs, detail: review("the two takes' saved evidence did not differ, so identical advice proves nothing") }), ['saved-evidence-did-not-differ']);
    assert.equal(await compared('J1', suite, { step: mine, detail: 'each differs', evidence: { scripted: 'pairs-unbound' } }), undefined);
    // Without a received response the check keeps its own verdict and is reported as a result, never as a finding.
    const held = await run({ verdict: 'HOLD', detail: 'no saved coaching pair to check', evidence: { reason: 'no_phrases' } });
    assert.equal(held.legs['J1.a'], 'HOLD');
    assert.equal('qualityFindings' in held.diagnostics.byOwner['J1.a'], false);
    // Read back: only what the writer makes, for its own leg and row; dropped only in the shortest form.
    const bound = { allowlist: ROW_ALLOWLIST, dispatchSuites: { [suite]: ['J1.a', 'J1.b'] } };
    const of = (owner, findings) => ({ byOwner: { [owner]: { notPassing: [], truncated: 0, qualityFindings: findings } }, unlisted: 0 });
    const good = [{ id: 'coaching-invents-nothing', codes: ['well:name'] }];
    assert.ok(readDiagnostics(of('J1.a', good), bound));
    for (const bad of [of('J1.b', good), of(SHARED, good), of('J1.a', []), of('J1.a', null), of('J1.a', [...good, ...good]), of('J1.a', [{ ...good[0], note: PLANTED[0] }]),
        of('J1.a', [{ id: 'coaching-invents-nothing', codes: [PLANTED[0]] }]), of('J1.a', [{ id: 'coaching-invents-nothing', codes: ['well:name', 'well:name'] }]), of('J1.a', [{ id: 'coaching-rendered', codes: ['code-unlisted'] }])])
        assert.equal(readDiagnostics(bad, bound), null, JSON.stringify(bad));
    assert.deepEqual(bareDiagnostics(of('J1.a', good), true), of('J1.a', good));
    assert.equal('qualityFindings' in bareDiagnostics(of('J1.a', good)).byOwner['J1.a'], false);
    // Every listed row is the row map's own, for a leg that asks for coaching.
    for (const r of QUALITY_ROWS) for (const s of r.suites) assert.equal(ROW_ALLOWLIST.get(s).get(r.step)?.id, r.id, `${s}: ${r.step}`);
});
