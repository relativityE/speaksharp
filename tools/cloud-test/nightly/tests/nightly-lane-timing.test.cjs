'use strict';
// Layout A (PO 12-22): the report shows each lane's start and end and the coaching peak per minute. Report only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { laneTiming, readCoachingMinutes, renderLaneTiming, legJobOf } = require('../nightly-lane-timing.cjs');
const { sentMinutes, budgetSuites, BUDGET_SUITES } = require('../hosted-coaching-entry.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');

const at = (m) => new Date(Date.UTC(2026, 11, 22, 3, 0) + m * 60000).toISOString().replace('.000Z', 'Z');
const job = (name, from, to, conclusion = 'success') => ({ name, conclusion, started_at: at(from), completed_at: at(to) });

test('each lane starts at its first job and ends at its last; skipped jobs never count', () => {
    const t = laneTiming({ minutes: [], jobs: [
        job('reviewed-browser-issuer', 0, 1),
        job('coaching-j1 / coaching', 1, 14), job('coaching-j1 / ordinary', 1, 1.5, 'skipped'), job('trial-j1-e', 14, 17),
        job('coaching-j3-a / coaching', 17, 27), job('coaching-j3-b / coaching', 27, 35), job('coaching-j8 / coaching', 35, 46),
        job('ordinary-j4-a / ordinary', 17, 24), job('ordinary-j7-c / ordinary', 45, 49),
        job('sandbox-deletion / stack', 17, 21), job('sandbox-j9-a / stack', 28, 32),
        job('ordinary-j6 / ordinary', 46, 48), job('nightly-journey-report', 49, 50),
    ] });
    const by = Object.fromEntries(t.lanes.map(l => [l.lane, l]));
    // PO 12-25 (60-minute limit): J6 runs at the end of the coaching lane, not alone after every lane.
    assert.deepEqual(Object.keys(by), ['J1 then J1.e', 'coaching lane', 'ordinary lane', 'stripe lane']);
    assert.deepEqual([by['J1 then J1.e'].start, by['J1 then J1.e'].end, by['J1 then J1.e'].ran], [at(1), at(17), 2]);
    assert.deepEqual([by['coaching lane'].start, by['coaching lane'].end, by['coaching lane'].minutes, by['coaching lane'].ran],
        [at(17), at(48), 31, 4]);
    assert.deepEqual([by['ordinary lane'].start, by['ordinary lane'].end], [at(17), at(49)]);
    assert.deepEqual([by['stripe lane'].start, by['stripe lane'].end, by['stripe lane'].ran], [at(17), at(32), 2]);
});

test('coaching peak per minute: the busiest whole minute, earliest on a tie; no list reads as unavailable', () => {
    const base = Math.floor(Date.UTC(2026, 11, 22, 3, 10) / 60000);
    assert.deepEqual(laneTiming({ jobs: [], minutes: [base, base + 1, base + 1, base + 5, base + 5] }).coachingPeak,
        { requests: 5, perMinute: 2, at: new Date((base + 1) * 60000).toISOString().replace('.000Z', 'Z') });
    assert.equal(laneTiming({ jobs: [], minutes: null }).coachingPeak, null);
    assert.equal(laneTiming({ jobs: [], minutes: [1.5] }).coachingPeak, null);
    assert.match(renderLaneTiming(laneTiming({ jobs: [], minutes: null })), /Coaching peak: unavailable\./);
    assert.match(renderLaneTiming(laneTiming({ jobs: [], minutes: [base, base] })), /Coaching peak: 2 request\(s\) in one minute \(03:10Z\), 2 in all\./);
});

test('a job still running or with an unreadable time leaves its lane unavailable, never guessed', () => {
    const t = laneTiming({ minutes: [], jobs: [{ name: 'trial-j1-e', conclusion: null, started_at: at(14), completed_at: null }] });
    assert.deepEqual(t.lanes.find(l => l.lane === 'J1 then J1.e'), { lane: 'J1 then J1.e', ran: 1, start: null, end: null, minutes: null });
    assert.equal(legJobOf('coaching-j3-a / coaching'), 'coaching-j3-a');
});

test('sent minutes come only from each suite\'s one budget row; anything malformed publishes none', () => {
    const t0 = Date.UTC(2026, 11, 22, 3, 10, 30);
    const count = (t) => (t === '' ? 0 : t.split(';').length);
    const row = (timeline, inFlight = '', browserRequests = count(timeline) + count(inFlight)) => JSON.stringify({ rows: [{ step: 'coaching request budget',
        verdict: 'PASS', evidence: { exchangeTimeline: timeline, inFlightTimeline: inFlight, browserRequests } }] });
    const rec = (sentAt) => ['answered', 200, sentAt, sentAt + 900, 900, 'a', 'b', 1].join('|');
    const open = (sentAt) => ['in_flight', '-', sentAt, 5_000, 'a', 'b', 1].join('|');
    const files = (...args) => new Map([['s.receipt.json', row(...args)]]);
    assert.deepEqual(sentMinutes(files(`${rec(t0)};${rec(t0 + 20_000)};${rec(t0 + 61_000)}`), ['s']),
        [Math.floor(t0 / 60000), Math.floor(t0 / 60000), Math.floor(t0 / 60000) + 1]);
    assert.deepEqual(sentMinutes(files(''), ['s']), []);
    assert.equal(sentMinutes(files(rec('-')), ['s']), null);
    assert.equal(sentMinutes(new Map([['s.receipt.json', '{"rows":[]}']]), ['s']), null);
    assert.equal(sentMinutes(files(Array.from({ length: 33 }, () => rec(t0)).join(';')), ['s']), null);
    // Codex on 02f23b4c: a request still in flight when the row was written was SENT, so its minute counts.
    assert.deepEqual(sentMinutes(files('', open(t0 + 61_000)), ['s']), [Math.floor(t0 / 60000) + 1]);
    assert.deepEqual(sentMinutes(files(rec(t0), open(t0 + 61_000)), ['s']), [Math.floor(t0 / 60000), Math.floor(t0 / 60000) + 1]);
    assert.equal(sentMinutes(files('', open('-')), ['s']), null);
    // Negative controls: a sent count the timelines do not account for (the review's case: 1 sent, nothing recorded), a
    // missing in-flight timeline or a missing or malformed sent count publish none, never an undercount.
    assert.equal(sentMinutes(files('', '', 1), ['s']), null);
    assert.equal(sentMinutes(files(rec(t0), '', 2), ['s']), null);
    assert.equal(sentMinutes(new Map([['s.receipt.json', JSON.stringify({ rows: [{ step: 'coaching request budget',
        evidence: { exchangeTimeline: rec(t0), browserRequests: 1 } }] })]]), ['s']), null);
    for (const browserRequests of [undefined, '1', -1, 1.5]) {
        assert.equal(sentMinutes(new Map([['s.receipt.json', JSON.stringify({ rows: [{ step: 'coaching request budget',
            evidence: { exchangeTimeline: rec(t0), inFlightTimeline: '', browserRequests } }] })]]), ['s']), null);
    }
});

// Codex on c289412f: J1 also binds the J1.d receipt, which writes no budget row (it shares J1's scenario budget). Its send
// minutes come from the one budget-owning receipt of each coaching dispatch, never from a receipt without a budget row.
test('send minutes are read only from the receipt that owns the dispatch budget', () => {
    const t0 = Date.UTC(2026, 11, 22, 3, 0);
    const rec = (sentAt) => ['answered', 200, sentAt, sentAt + 900, 900, 'a', 'b', 1].join('|');
    const budget = JSON.stringify({ rows: [{ step: 'coaching request budget', verdict: 'PASS',
        evidence: { exchangeTimeline: rec(t0), inFlightTimeline: '', browserRequests: 1 } }] });
    const j1 = DISPATCHES.find((d) => d.id === 'J1');
    assert.deepEqual(budgetSuites(Object.keys(j1.suites)), ['open-mic-first-session']);
    const files = new Map([['open-mic-first-session.receipt.json', budget],
        ['returning-signout-j1d.receipt.json', JSON.stringify({ rows: [{ step: 'J1.d:history preserved', verdict: 'PASS' }] })]]);
    assert.deepEqual(sentMinutes(files, budgetSuites(Object.keys(j1.suites))), [Math.floor(t0 / 60000)]);
    // Control: counting the J1.d receipt as a budget owner is what made J1's minutes unavailable. (G10: J1.d now runs on
    // its own account and J1 no longer binds its receipt; the control keeps the old pairing.)
    assert.equal(sentMinutes(files, [...Object.keys(j1.suites), 'returning-signout-j1d']), null);
    // Every coaching dispatch binds exactly one budget-owning receipt; a dispatch that binds none publishes none, never zero.
    for (const id of ['J1', 'J3.a', 'J3.b', 'J8']) {
        const d = DISPATCHES.find((x) => x.id === id);
        assert.equal(budgetSuites(Object.keys(d.suites)).length, 1, id);
    }
    assert.ok(BUDGET_SUITES.every((s) => DISPATCHES.some((d) => Object.hasOwn(d.suites ?? {}, s))));
    assert.equal(sentMinutes(files, budgetSuites(['returning-signout-j1d'])), null);
    // The budget-owning receipt is still strict: no budget row there is still unavailable.
    assert.equal(sentMinutes(new Map([['open-mic-first-session.receipt.json', '{"rows":[]}']]), ['open-mic-first-session']), null);
});

test('reads every executed coaching disposition; a malformed one makes the peak unavailable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-timing-'));
    try {
        const put = (id, body) => {
            const dir = path.join(root, `nightly-coaching-${id}-77-1`);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, id === 'J8' ? 'nightly-j8-disposition.json' : 'nightly-coaching-disposition.json'), JSON.stringify(body));
        };
        const ran = (job) => ({ name: `${job} / run`, conclusion: 'success', started_at: at(0), completed_at: at(5) });
        const skipped = (job) => ({ name: job, conclusion: 'skipped', started_at: null, completed_at: null });
        put('J1', { executed: true, coachingSentMinutes: [10, 11] });
        put('J3.a', { admitted: false, executed: false });
        put('J8', { executed: true, coachingSentMinutes: [12] });
        // J3.b left no disposition and its job never started: it provably sent nothing.
        const jobs = [ran('coaching-j1'), skipped('coaching-j3-b'), ran('coaching-j8')];
        assert.deepEqual(readCoachingMinutes(root, '77', jobs), [10, 11, 12]);
        assert.deepEqual(readCoachingMinutes(root, '77', []), [10, 11, 12]);
        // Codex on f1d9bd1e: unknown is never zero. A job that started but left no disposition, or no readable job list.
        assert.equal(readCoachingMinutes(root, '77', [...jobs, ran('coaching-j3-b')]), null);
        assert.equal(readCoachingMinutes(root, '77', null), null);
        assert.equal(readCoachingMinutes(root, '77'), null);
        // Admitted (reserved or launched) but without a proven execution: its sends are unknown.
        for (const body of [{ executed: false }, { admitted: true, executed: false, stop: true, reason: 'coaching-launched-without-exact-proof' },
            { admitted: false }, { admitted: 'false', executed: false }]) {
            put('J3.a', body);
            assert.equal(readCoachingMinutes(root, '77', jobs), null, JSON.stringify(body));
        }
        put('J3.a', { admitted: false, executed: false });
        put('J3.b', { executed: true });
        assert.equal(readCoachingMinutes(root, '77', jobs), null);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the CLI reads an unreadable job list as null, never as an empty one', () => {
    const cli = fs.readFileSync(path.join(__dirname, '..', 'nightly-lane-timing-cli.cjs'), 'utf8');
    assert.match(cli, /let jobs = null;/);
    assert.match(cli, /catch \{ jobs = null; \}/);
    assert.match(cli, /readCoachingMinutes\(root, runId, jobs\)/);
    assert.doesNotMatch(cli, /jobs = \[\]/);
});

test('the workflow runs the timing step in the report job, report only, before the verdict, with a read token', () => {
    const yml = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows', 'nightly-node.yml'), 'utf8');
    const report = yml.slice(yml.indexOf('\n  nightly-journey-report:\n'), yml.indexOf('\n  nightly-cleanup-writer:\n'));
    const step = report.indexOf('- name: Lane timing and coaching peak (report only)');
    assert.ok(step > 0 && step < report.indexOf('- name: Nightly verdict for the selected checks'));
    const body = report.slice(step, report.indexOf('\n      - ', step + 1));
    assert.match(body, /continue-on-error: true/);
    assert.match(body, /GH_TOKEN: \$\{\{ github\.token \}\}/);
    assert.match(body, /nightly-lane-timing-cli\.cjs/);
    assert.match(report, /^    permissions:\n      contents: read\n      actions: read$/m, 'the report job keeps read-only permissions');
    assert.doesNotMatch(yml.slice(yml.indexOf('\n  nightly-cleanup-writer:\n')), /nightly-lane-timing/, 'the cleanup writer never runs it');
});

test('the report artifact keeps the timing file beside the report, from the same workspace, without changing the verdict step', () => {
    const yml = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows', 'nightly-node.yml'), 'utf8');
    const report = yml.slice(yml.indexOf('\n  nightly-journey-report:\n'), yml.indexOf('\n  nightly-cleanup-writer:\n'));
    // The CLI writes into the workspace, so both files share one root and the artifact layout stays flat.
    assert.match(report, /nightly-lane-timing-cli\.cjs nightly-lane-timing\.json >> "\$GITHUB_STEP_SUMMARY"/);
    assert.doesNotMatch(report, /RUNNER_TEMP\/nightly-lane-timing\.json/);
    const upload = report.slice(report.indexOf('name: nightly-journey-report-${{ github.run_id }}-1'));
    assert.match(upload, /^          path: \|\n            nightly-journey-report\.json\n            nightly-lane-timing\.json\n          if-no-files-found: error\n/m);
    // The timing step still can't fail the job, and runs before the upload and the verdict.
    const at = (s) => report.indexOf(s);
    assert.ok(at('- name: Lane timing and coaching peak (report only)') < at('name: nightly-journey-report-${{ github.run_id }}-1'));
    assert.ok(at('name: nightly-journey-report-${{ github.run_id }}-1') < at('- name: Nightly verdict for the selected checks'));
    assert.equal((yml.match(/nightly-lane-timing\.json/g) ?? []).length, 2, 'written once, uploaded once; never read by a gate');
});
