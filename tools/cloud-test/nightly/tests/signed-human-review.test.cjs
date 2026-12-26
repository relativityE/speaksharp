"use strict";
// A person's signed answers for J1 and J3.a count only in a separate finalized report: on artifacts that GitHub's own record of the run vouches
// for, and only through a fresh run of the existing finalizer on the run's kept files and the signed worksheet. The run's own report is never
// changed. Missing, edited, mismatched or unaccepted answers leave the legs held, and nothing but the questions for a person can be settled.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { crc32 } = require('node:zlib');
const P = require('../planned-checks.cjs');
const { SELECTION_PLAN: { rowsForLeg } } = require('../receipt-subtests.cjs');
const { ROW_ALLOWLIST, rowDiagnostics } = require('../coaching-row-allowlist.cjs');
const { REVIEW_SUITES, pairDigest } = require('../human-review-evidence.cjs');
const { renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
const { finalizedNightlyReport, main, renderFinalizedSummary } = require('../finalized-nightly-report-cli.cjs');
const { scoreDispatch } = require('../regression-run.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { STATES, readSignedReview, runFinalizer } = require('../signed-human-review.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { withSettlement } = require('./settled-files.cjs');

const servedSha = 'b'.repeat(40), orchestrationSha = 'a'.repeat(40), binding = { runId: '128', attempt: 1, orchestrationSha, servedSha };
const sha = (x) => createHash('sha256').update(x).digest('hex');
const LEGS = { J1: ['J1.a', 'J1.b'], 'J3.a': ['J3.a'] };
const QUESTIONS = {
    J1: [['open_mic_coaching_relevant', 'human: coaching is about this speech'], ['open_mic_uh_detected', 'human: spoken "uh" detected and saved (human speech)']],
    'J3.a': [['focus_coaching_covers_points', 'human: Focus coaching helps cover the chosen points']],
};
const PASSED = { J1: { open_mic_coaching_relevant: 'PASS | PO · 2026-12-25' }, 'J3.a': { focus_coaching_covers_points: 'PASS | PO · 2026-12-25' } };
const REVIEW = (dispatch) => `nightly-human-review-${dispatch}-128-1`, REPORT = 'nightly-journey-report-128-1';

// Only the readback may settle these two: the receipt always holds them.
const RECEIVED = / telemetry received$/, settle = (rows) => rows.map((r) => (RECEIVED.test(r.step) && r.verdict === 'HOLD' ? { ...r, verdict: 'PASS' } : r));
/** The receipt as the run writes it: every automated check the finalizer and the plan need passed, one report-only HOLD, and the questions open. */
function receiptOf(dispatch, { rows = (x) => x, testStatus = 'passed' } = {}) {
    const planned = dispatch === 'J1' ? LEGS.J1.flatMap((leg) => rowsForLeg(leg).flatMap((row) => P.sourcesOf(leg, row))) : [];
    const steps = new Set([...ROW_ALLOWLIST.get(REVIEW_SUITES[dispatch]).keys(), 'receipt content-free', 'revisit is not a generation', 'run-owned cleanup', ...planned]);
    for (const step of ['base_q4 primary', ...QUESTIONS[dispatch].map(([, step]) => step)]) steps.delete(step);
    return { suite: REVIEW_SUITES[dispatch], release: servedSha, meta: { runScope: 'diagnostic', fixtureKind: 'synthetic', diagnosticSpec: 'spec.ts' }, nonGating: [{ step: 'base_q4 primary', verdict: 'HOLD' }], testStatus,
        readback: { journeys: [{ journeyId: 'j-1', stages: ['session_during'] }], reportedJourneyIds: [], missingBindings: [] },
        rows: rows([{ step: 'base_q4 primary', verdict: 'HOLD', detail: '' }, ...[...steps].map((step) => ({ step, verdict: RECEIVED.test(step) ? 'HOLD' : 'PASS', detail: '' })),
            ...QUESTIONS[dispatch].map(([observationId, step]) => ({ step, verdict: 'HUMAN', detail: '', evidence: { observationId, runbookRow: 'row', passCriterion: 'c' } }))]) };
}
const sheet = (dispatch, answers = {}) => ['# RWT human-check worksheet', '', `Suite: \`${REVIEW_SUITES[dispatch]}\``, `Deployed SHA: \`${servedSha}\``, 'Journey ids: `j-1`', `Receipt: \`${REVIEW_SUITES[dispatch]}.receipt.json\``, '',
    '| Observation id | Runbook row | Question | Observation needed to decide (pass criterion) | Result (PASS/FAIL) | Observer · date |', '|---|---|---|---|---|---|',
    ...QUESTIONS[dispatch].map(([id, step]) => `| \`${id}\` | row | ${step.slice(7)} | c | ${answers[id] ?? ' | '} |`)].join('\n') + '\n';
/** The finalizer's result for exactly these texts (rwt-finalize-receipt.mts), modelled so that every case below runs offline; the last test uses the real one. */
async function modelFinalizer({ suite, receipt, readback, worksheet }) {
    const r = JSON.parse(receipt), cells = new Map(worksheet.split('\n').filter((l) => l.startsWith('| `')).map((l) => { const c = l.split('|').map((x) => x.trim()); return [c[1].replaceAll('`', ''), [c[5].toUpperCase(), c[6]]]; }));
    const humans = r.rows.filter((x) => x.verdict === 'HUMAN'), automated = settle(r.rows).filter((x) => x.verdict !== 'HUMAN' && x.step !== 'base_q4 primary'), errors = [];
    const humanObservations = humans.map(({ evidence: { observationId: id, runbookRow } }) => {
        const [result, observer] = cells.get(id) ?? ['', ''], optional = id === 'open_mic_uh_detected' && result === '';
        if (!optional && (!['PASS', 'FAIL'].includes(result) || !observer)) errors.push(id);
        return { id, runbookRow, result: optional ? 'optional_not_observed' : result };
    });
    const verdicts = [...automated.map((x) => x.verdict), ...humanObservations.filter((h) => h.id !== 'open_mic_uh_detected').map((h) => h.result)];
    return JSON.stringify({ suite, release: r.release, receiptSha256: sha(receipt), worksheetSha256: sha(worksheet), readbackSha256: sha(readback), status: errors.length ? 'binding_error' : 'final',
        finalAcceptance: verdicts.includes('FAIL') ? 'FAIL' : 'INCOMPLETE', automatedRowsAllPass: automated.every((x) => x.verdict === 'PASS'), external: automated.filter((x) => x.verdict === 'EXTERNAL').map(({ step }) => ({ step, detail: '' })),
        successfulCoachingOutstanding: automated.some((x) => x.verdict === 'EXTERNAL'), humanObservations, errors });
}
/**
 * One dispatch as the run leaves it (`disposition`, `kept`), and the person's copies (`signed`). `answers: null` is not signed. `heldByQuestions`: the
 * run was scored while an open question still held its legs (before 26 Dec), which is what a signature settles.
 */
async function dispatchFiles(dispatch, { receipt = {}, kept = (x) => x, answers = PASSED[dispatch], disposition = (x) => x, manifest = (x) => x, worksheet = (x) => x, final = (x) => x, alsoKept = (x) => x, alsoSigned = (x) => x, finalize = modelFinalizer, heldByQuestions = true } = {}) {
    const suite = REVIEW_SUITES[dispatch], expected = DISPATCHES.find((d) => d.id === dispatch), settled = JSON.stringify(receiptOf(dispatch, receipt));
    const readback = JSON.stringify({ suite, release: servedSha, journeys: [{ journeyId: 'j-1', stages: ['session_during'], verdict: 'QUALIFIED' }], missingBindings: [] });
    const score = scoreDispatch(expected, withSettlement(new Map([[`${suite}.receipt.json`, JSON.stringify({ ...JSON.parse(settled), rows: settle(JSON.parse(settled).rows) })], [`${suite}.readback-verdicts.json`, readback]])), servedSha);
    const projected = JSON.parse(settled);
    delete projected.nonGating;
    const files = { [`${suite}.receipt.json`]: JSON.stringify(kept(projected)), [`${suite}.readback-verdicts.json`]: readback, [`${suite}.human-worksheet.md`]: sheet(dispatch), [`${suite}.coaching-review.json`]: '{"judgement":"pending"}' };
    const digests = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha(text)])), pairSha256 = pairDigest(digests);
    const checks = P.dispatchChecks({ dispatchId: dispatch, suites: score.suites });
    const own = disposition({ admitted: true, executed: true, qualification: 'nightly-only', stop: score.stop !== null, executedLegs: LEGS[dispatch], reason: 'scored-settled-receipts', binding,
        legs: Object.fromEntries([...score.legs].map(([id, v]) => [id, heldByQuestions && v.outcome === 'PASS' ? 'HOLD' : v.outcome])), diagnostics: rowDiagnostics(score.suites, { dispatchSuites: expected.suites }), ...(dispatch === 'J1' ? { plannedChecks: P.publishedChecks(checks) } : {}), humanReview: pairSha256 });
    files['manifest.json'] = JSON.stringify(manifest({ schema: 'nightly-human-review/v1', dispatch, suite, runId: '128', attempt: 1, orchestrationSha, servedSha, sources: {}, files: digests, pairSha256 }));
    const signed = { ...files };
    if (answers) {
        const text = signed[`${suite}.human-worksheet.md`] = worksheet(sheet(dispatch, answers));
        signed[`${suite}.final.json`] = JSON.stringify(final(JSON.parse(await finalize({ suite, receipt: files[`${suite}.receipt.json`], readback, worksheet: text }))), null, 2);
    }
    return { disposition: own, kept: alsoKept(files), signed: alsoSigned(signed) };
}
/** A zip of `files`, stored as they are: what GitHub serves for one artifact. */
function zipOf(files) {
    const parts = [], directory = [];
    let at = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text), id = Buffer.from(name), common = Buffer.alloc(26);
        common.writeUInt16LE(20, 0); common.writeUInt32LE(crc32(data), 10); common.writeUInt32LE(data.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(id.length, 22);
        parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, id, data);
        directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, Buffer.alloc(10), Buffer.from(Uint32Array.of(at).buffer), id);
        at += 30 + id.length + data.length;
    }
    const central = Buffer.concat(directory), end = Buffer.alloc(18), count = Object.keys(files).length;
    end.writeUInt16LE(count, 4); end.writeUInt16LE(count, 6); end.writeUInt32LE(central.length, 8); end.writeUInt32LE(at, 12);
    return Buffer.concat([...parts, central, Buffer.from('PK\x05\x06', 'latin1'), end]);
}
const github = (zips, { run = {}, artifact = (x) => x, list = (x) => x } = {}) => async (url) => {
    const repo = { full_name: 'relativityE/speaksharp' };
    if (url === '/repos/relativityE/speaksharp/actions/runs/128') return { id: 128, run_attempt: 1, head_sha: orchestrationSha, status: 'completed', head_branch: 'main', path: '.github/workflows/nightly-node.yml', repository: repo, head_repository: repo, ...run };
    const page = Number(/^\/repos\/relativityE\/speaksharp\/actions\/runs\/128\/artifacts\?per_page=100&page=(\d+)$/.exec(url)?.[1]);
    assert.ok(page >= 1, url);
    const artifacts = list(Object.entries(zips).map(([name, bytes]) => artifact({ name, digest: `sha256:${sha(bytes)}`, workflow_run: { id: 128, head_sha: orchestrationSha } })));
    return { total_count: artifacts.length, artifacts: artifacts.slice((page - 1) * 100, page * 100) };
};
/** The finished run as GitHub holds it and as someone downloaded it, then its finalized report. `atGithub` changes both; `tamper` only the download. */
async function report(t, dispatches, { atGithub = (x) => x, tamper, record, finalize = modelFinalizer, makeReport, passed = [] } = {}) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'signed-review-')), at = (...x) => path.join(base, ...x);
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: orchestrationSha, input: { runId: '128', attempt: 1 } });
    const artifacts = { 'nightly-plan-128-1': { 'nightly-plan.json': JSON.stringify(plan) } };
    for (const [dispatch, { disposition, kept }] of Object.entries(dispatches)) {
        artifacts[`nightly-coaching-${dispatch}-128-1`] = { 'nightly-coaching-disposition.json': JSON.stringify(disposition) };
        artifacts[REVIEW(dispatch)] = Object.fromEntries(Object.entries(kept).filter(([, text]) => text !== null));
    }
    const write = async (dir, files) => { await fs.mkdir(dir, { recursive: true }); for (const [name, text] of Object.entries(files)) if (text !== null) await fs.writeFile(path.join(dir, name), text); };
    for (const [name, files] of Object.entries(artifacts)) await write(at('run', name), files);
    // The run's own report, made by its own command from the same artifacts. It never reads a signature.
    const original = await reportFromHostedArtifacts({ root: at('run'), binding, planDigest: plan.digest }), originalText = JSON.stringify(original);
    assert.deepEqual(Object.values(LEGS).flat().filter((id) => original.selection.parents[id].status === 'PASS'), passed);
    artifacts[REPORT] = { 'nightly-journey-report.json': originalText };
    const zips = Object.fromEntries(Object.entries(atGithub(artifacts)).map(([name, files]) => [name, zipOf(files)]));
    await write(at('zips'), Object.fromEntries(Object.entries(zips).map(([name, bytes]) => [`${name}.zip`, bytes])));
    for (const [dispatch, { signed }] of Object.entries(dispatches)) await write(at('signed', REVIEW(dispatch)), signed);
    if (tamper) await tamper({ at, artifacts, zips });
    const readGithub = github({ ...zips, 'unrelated-128': Buffer.from('never read') }, record), input = { zips: at('zips'), signed: at('signed'), runId: '128', readGithub, finalize, ...(makeReport ? { makeReport } : {}) };
    const { refused, name, finalized } = await finalizedNightlyReport(input);
    if (refused) return { refused, name, input };
    assert.deepEqual([finalized.original.sha256, finalized.original.verdict], [sha(originalText), original.selection.verdict]);
    const r = finalized.report;
    return { r, at, input, original, finalized, summary: renderFinalizedSummary(finalized), states: Object.fromEntries(Object.entries(finalized.signatures).map(([d, v]) => [d, v.state])), statuses: Object.fromEntries(Object.values(LEGS).flat().map((id) => [id, r.selection.parents[id].status])) };
}
const HELD = { 'J1.a': 'NOT_SET', 'J1.b': 'NOT_SET' };
const both = (statuses) => ({ 'J1.a': statuses['J1.a'], 'J1.b': statuses['J1.b'] });
const J1 = async (t, edit, options) => report(t, { J1: await dispatchFiles('J1', edit) }, options);

test('unsigned, J1.a, J1.b and J3.a stay held; signed and finalized for this run, all three count, and the blank optional question never reads as a pass', async (t) => {
    const unsigned = { J1: await dispatchFiles('J1', { answers: null }), 'J3.a': await dispatchFiles('J3.a', { answers: null }) }, signed = { J1: await dispatchFiles('J1'), 'J3.a': await dispatchFiles('J3.a') };
    const before = await report(t, unsigned);
    assert.deepEqual(before.statuses, { ...HELD, 'J3.a': 'NOT_SET' });
    assert.deepEqual(before.states, { J1: 'not-signed', 'J3.a': 'not-signed' });
    assert.match(before.summary, /- \*\*J1\*\*: not signed yet\./);
    assert.match(before.summary, /coaching quality, reviewed separately/);
    const after = await report(t, signed);
    assert.deepEqual(after.statuses, { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J3.a': 'PASS' });
    assert.deepEqual(after.states, { J1: 'counted', 'J3.a': 'counted' });
    const { summary } = after;
    assert.match(summary, /The run's own report is unchanged\. Its verdict was INVALID/);
    assert.match(summary, /All 6 artifacts read here match the SHA-256 that GitHub records for the run\./);
    assert.match(summary, /- \*\*J1\*\*: signed and scored J1\.a PASS, J1\.b PASS\. Each leg still needs its own planned checks to pass\./);
    assert.match(summary, /\*\*J1\.a, OPTIONAL NOT OBSERVED\*\*: human-uh-detected/);
    assert.doesNotMatch(summary, /for a person to answer|coaching quality, reviewed separately/);
    assert.deepEqual(after.r.supplemental.plannedChecks.tally, after.original.supplemental.plannedChecks.tally, 'no automated count moves');
    assert.notEqual(after.r.selection.verdict, 'PASS', 'the other legs did not run');
    assert.equal(after.r.selection.fullPass, false);
    // Each dispatch counts only by its own signature.
    const one = await report(t, { J1: unsigned.J1, 'J3.a': signed['J3.a'] });
    assert.deepEqual(one.statuses, { ...HELD, 'J3.a': 'PASS' });
});

test('PO 26 Dec: a run whose automated checks passed passes unsigned, and no later answer moves it', async (t) => {
    const all = Object.values(LEGS).flat(), scored = { heldByQuestions: false };
    for (const answers of [null, PASSED, { J1: { open_mic_coaching_relevant: 'FAIL | PO' }, 'J3.a': { focus_coaching_covers_points: 'FAIL | PO' } }]) {
        const files = async (dispatch) => dispatchFiles(dispatch, { ...scored, answers: answers && answers[dispatch] });
        const x = await report(t, { J1: await files('J1'), 'J3.a': await files('J3.a') }, { passed: all });
        assert.deepEqual(x.statuses, { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J3.a': 'PASS' });
        if (answers) continue;
        // The run's own report names both questions as reviewed separately, and asks a person for nothing.
        const own = renderHostedNightlySummary(x.original);
        assert.match(own, /\*\*J1\.a, coaching quality, reviewed separately\*\*: human-coaching-about-speech\./);
        assert.match(own, /\*\*J3\.a, coaching quality, reviewed separately\*\*: human-focus-coaching-covers-points\./);
        assert.doesNotMatch(own, /for a person to answer/);
    }
    // Negative controls: one automated check held or failed still decides J3.a, whatever the quality question says; J1 is not moved by it.
    for (const [verdict, status] of [['HOLD', 'NOT_SET'], ['FAIL', 'FAIL']]) for (const answers of [null, PASSED['J3.a']]) {
        const rows = (list) => list.map((r) => (r.step === 'session saved' ? { ...r, verdict } : r)), focus = await dispatchFiles('J3.a', { ...scored, answers, receipt: { rows } });
        assert.ok(JSON.parse(focus.kept['focus-points-session.receipt.json']).rows.some((r) => r.step === 'session saved' && r.verdict === verdict));
        const x = await report(t, { J1: await dispatchFiles('J1', { ...scored, answers: null }), 'J3.a': focus }, { passed: LEGS.J1 });
        assert.deepEqual(x.statuses, { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J3.a': status }, verdict);
    }
    // And a readback swapped after the rows were settled with it, or none at all, leaves J3.a held.
    const expected = DISPATCHES.find((d) => d.id === 'J3.a'), suite = REVIEW_SUITES['J3.a'], file = `${suite}.readback-verdicts.json`, settled = JSON.stringify({ ...receiptOf('J3.a'), rows: settle(receiptOf('J3.a').rows) });
    const back = (journeyId) => JSON.stringify({ suite, release: servedSha, journeys: [{ journeyId, stages: ['session_during'], verdict: 'QUALIFIED' }], missingBindings: [] });
    const legWith = (edit) => { const files = withSettlement(new Map([[`${suite}.receipt.json`, settled], [file, back('j-1')]])); edit(files); return scoreDispatch(expected, files, servedSha).legs.get('J3.a').outcome; };
    assert.deepEqual([legWith(() => {}), legWith((f) => f.set(file, back('j-2'))), legWith((f) => f.delete(file))], ['PASS', 'HOLD', 'HOLD']);
});

test('a required answer of FAIL fails its legs, an optional one of FAIL holds them, and a blank required one is not accepted', async (t) => {
    const fail = await J1(t, { answers: { open_mic_coaching_relevant: 'FAIL | PO' } });
    assert.deepEqual([both(fail.statuses), fail.states.J1], [{ 'J1.a': 'FAIL', 'J1.b': 'FAIL' }, 'counted']);
    const uh = await J1(t, { answers: { ...PASSED.J1, open_mic_uh_detected: 'FAIL | PO' } });
    assert.deepEqual([both(uh.statuses), uh.states.J1], [HELD, 'not-passing']);
    const answered = await J1(t, { answers: { ...PASSED.J1, open_mic_uh_detected: 'PASS | PO' } });
    assert.equal(answered.statuses['J1.a'], 'PASS');
    assert.equal(answered.r.supplemental.plannedChecks.humanOpen, undefined);
    const blank = await J1(t, { answers: {} });
    assert.deepEqual([both(blank.statuses), blank.states.J1], [HELD, 'answers-not-finalized']);
});

test('only a fresh run of the finalizer is scored: a hand-edited result never moves a leg, whichever field was edited', async (t) => {
    const suite = REVIEW_SUITES.J1, failed = { receipt: { rows: (rows) => rows.map((r) => (r.step === 'session PDF' ? { ...r, verdict: 'HOLD' } : r)) }, disposition: (d) => ({ ...d, diagnostics: clean.disposition.diagnostics }) };
    const clean = await dispatchFiles('J1');
    // The kept receipt holds a check, the run's published rows are made to look clean, and only the finalizer still knows.
    const honest = await J1(t, failed);
    assert.deepEqual([both(honest.statuses), honest.states.J1], [HELD, 'not-passing']);
    for (const edit of [{ automatedRowsAllPass: true }, { finalAcceptance: 'PASS' }, { automatedRowsAllPass: true, finalAcceptance: 'PASS' }]) {
        const x = await J1(t, { ...failed, final: (f) => ({ ...f, ...edit }) });
        assert.deepEqual([both(x.statuses), x.states.J1], [HELD, 'signed-result-differs'], JSON.stringify(edit));
    }
    // A required answer of FAIL, or a blank one, with a result edited to say PASS.
    const claimPass = (f) => ({ ...f, status: 'final', errors: [], finalAcceptance: 'INCOMPLETE', automatedRowsAllPass: true, humanObservations: f.humanObservations.map((h) => ({ ...h, result: h.id === 'open_mic_uh_detected' ? h.result : 'PASS' })) });
    for (const [answers, state] of [[{ open_mic_coaching_relevant: 'FAIL | PO' }, 'signed-result-differs'], [{}, 'answers-not-finalized'], [{ open_mic_coaching_relevant: 'PASS | ' }, 'answers-not-finalized'], [{ open_mic_coaching_relevant: 'YES | PO' }, 'answers-not-finalized']]) {
        const x = await J1(t, { answers, final: claimPass });
        assert.deepEqual([both(x.statuses), x.states.J1], [HELD, state], JSON.stringify(answers));
    }
    // Any other field: the signed result must be the finalizer's own, whole.
    for (const edit of [{ status: 'binding_error' }, { errors: ['x'] }, { errors: undefined }, { receiptSha256: '0'.repeat(64) }, { worksheetSha256: '0'.repeat(64) }, { readbackSha256: null }, { release: 'c'.repeat(40) }, { suite: 'other' },
        { humanObservations: [] }, { external: [{ step: 'x', detail: '' }] }, { successfulCoachingOutstanding: true }, { added: true }]) {
        const x = await J1(t, { final: (f) => ({ ...f, ...edit }) });
        assert.deepEqual([both(x.statuses), x.states.J1], [HELD, 'signed-result-differs'], JSON.stringify(edit));
    }
    const garbled = await J1(t, { alsoSigned: (f) => ({ ...f, [`${suite}.final.json`]: 'not json' }) });
    assert.deepEqual([both(garbled.statuses), garbled.states.J1], [HELD, 'signed-result-differs']);
    // A finalizer that cannot run refuses the whole report.
    assert.equal((await J1(t, {}, { finalize: async () => { throw new Error('not installed'); } })).refused, 'finalizer-could-not-run');
});

test('a missing or mismatched signature holds the legs, each with its own fixed reason', async (t) => {
    const suite = REVIEW_SUITES.J1, W = `${suite}.human-worksheet.md`, F = `${suite}.final.json`;
    const cases = [
        // The kept files are not the ones this run published a digest for.
        ...[['runId', '127'], ['attempt', 2], ['orchestrationSha', 'c'.repeat(40)], ['servedSha', 'c'.repeat(40)], ['dispatch', 'J3.a'], ['suite', 'other'], ['schema', 'x']]
            .map(([key, value]) => ['kept-files-not-this-run', { manifest: (m) => ({ ...m, [key]: value }) }]),
        ['kept-files-not-this-run', { disposition: (d) => ({ ...d, humanReview: 'd'.repeat(64) }) }],
        ...['receipt.json', 'readback-verdicts.json', 'human-worksheet.md', 'coaching-review.json'].flatMap((x) => [(text) => `${text} `, () => null]
            .map((edit) => ['kept-files-not-this-run', { alsoKept: (f) => ({ ...f, [`${suite}.${x}`]: edit(f[`${suite}.${x}`]) }) }])),
        ...['not json', null].map((text) => ['kept-files-not-this-run', { alsoKept: (f) => ({ ...f, 'manifest.json': text }) }]),
        // Anything but an answer cell changed in the worksheet.
        ['worksheet-changed', { worksheet: (x) => x.replace('coaching is about this speech', 'coaching exists') }],
        ['worksheet-changed', { worksheet: (x) => `${x}a note\n` }],
        ['worksheet-changed', { worksheet: (x) => x.replace(/^\| `open_mic_uh_detected`.*\n/m, '') }],
        ['worksheet-changed', { worksheet: (x) => x.replace(servedSha, 'c'.repeat(40)) }],
        // Not signed, or signed and then changed.
        ['not-signed', { alsoSigned: (f) => ({ ...f, [F]: null }) }],
        ['not-signed', { alsoSigned: (f) => ({ ...f, [W]: null }) }],
        ['signed-result-differs', { alsoSigned: (f) => ({ ...f, [W]: f[W].replace('PASS | PO', 'PASS | another person') }) }],
        // The test itself did not pass, or its result is not known.
        ...['failed', 'timedOut', 'interrupted', 'skipped', null, undefined].map((testStatus) => ['not-passing', { kept: (r) => ({ ...r, testStatus }) }]),
        // The kept receipt does not prove the cleanup, whatever the run published.
        ...['HOLD', 'FAIL'].map((verdict) => ['scorer-stopped', { kept: (r) => ({ ...r, rows: r.rows.map((x) => (x.step === 'run-owned cleanup' ? { ...x, verdict } : x)) }) }]),
        ['scorer-stopped', { kept: (r) => ({ ...r, rows: r.rows.filter((x) => x.step !== 'run-owned cleanup') }) }],
    ];
    for (const [state, edit] of cases) {
        const { statuses, states } = await J1(t, edit);
        assert.deepEqual([both(statuses), states.J1], [HELD, state], JSON.stringify([state, Object.keys(edit), String(Object.values(edit)[0])]));
    }
    // Another run's signed files, complete and consistent with each other, are not this run's.
    const other = await dispatchFiles('J1', { kept: (r) => ({ ...r, meta: { ...r.meta, fixture: 'other' } }) }), mine = await dispatchFiles('J1');
    const mixed = await report(t, { J1: { ...mine, signed: other.signed } });
    assert.deepEqual([both(mixed.statuses), mixed.states.J1], [HELD, 'signed-result-differs']);
    // A run that kept no files, or published an unreadable digest, has nothing to sign.
    for (const humanReview of [undefined, 'x', 7]) assert.deepEqual((await J1(t, { disposition: (d) => ({ ...d, humanReview }) })).states, {});
});

test('a signature never changes what the run observed: a FAIL, a hold for another reason, a leg that did not run and unproven cleanup all stand', async (t) => {
    const change = (step, verdict) => ({ receipt: { rows: (rows) => rows.map((r) => (r.step === step ? { ...r, verdict } : r)) } });
    // The kept copy claims a clean run, and only the run's own published results say otherwise.
    const claimClean = { kept: (r) => ({ ...r, rows: r.rows.map((x) => (['HUMAN', 'PASS'].includes(x.verdict) || x.step === 'base_q4 primary' ? x : { ...x, verdict: 'PASS' })) }) };
    for (const [verdict, want] of [['FAIL', 'FAIL'], ['HOLD', 'NOT_SET'], ['EXTERNAL', 'NOT_SET']]) {
        const x = await J1(t, { ...change('session PDF', verdict), ...claimClean });
        assert.deepEqual([x.statuses['J1.a'], x.states.J1], [want, 'run-held-for-another-reason'], verdict);
        assert.notEqual(x.statuses['J1.b'], 'PASS');
    }
    const J3 = await report(t, { 'J3.a': await dispatchFiles('J3.a', { ...change('Focus coaching rendered', 'HOLD'), ...claimClean }) });
    assert.deepEqual([J3.statuses['J3.a'], J3.states['J3.a']], ['NOT_SET', 'run-held-for-another-reason']);
    const own = (edit) => (d) => ({ ...d, diagnostics: { ...d.diagnostics, byOwner: { 'J1.a': { ...d.diagnostics.byOwner['J1.a'], ...edit(d.diagnostics.byOwner['J1.a']) } } } });
    for (const disposition of [...[{ diagnostics: undefined }, { stop: true }, { reason: 'independent-telemetry-readback-not-proven' }].map((edit) => (d) => ({ ...d, ...edit })), (d) => ({ ...d, diagnostics: { ...d.diagnostics, unlisted: 1 } }),
        own(() => ({ truncated: 1 })), own((b) => ({ notPassing: b.notPassing.map((r) => ({ ...r, verdict: 'HOLD' })) }))]) {
        const x = await J1(t, { disposition });
        assert.deepEqual([both(x.statuses), x.states.J1], [HELD, 'run-held-for-another-reason'], String(disposition));
    }
    // The run's own FAIL or PASS for a leg is kept, a leg that did not execute gets nothing, and unproven cleanup still holds.
    const observed = await J1(t, { disposition: (d) => ({ ...d, legs: { ...d.legs, 'J1.b': 'FAIL' } }) });
    assert.deepEqual(both(observed.statuses), { 'J1.a': 'PASS', 'J1.b': 'FAIL' });
    const notRun = await J1(t, { disposition: (d) => ({ ...d, executedLegs: ['J1.a'] }) });
    assert.deepEqual(both(notRun.statuses), { 'J1.a': 'PASS', 'J1.b': 'NOT_SET' });
    const cleanup = await J1(t, { ...change('run-owned cleanup', 'HOLD'), ...claimClean });
    assert.deepEqual(both(cleanup.statuses), HELD);
    // J1.a and J1.b still need every planned row of their own.
    const row = await J1(t, { disposition: (d) => ({ ...d, plannedChecks: undefined }) });
    assert.deepEqual([both(row.statuses), row.states.J1], [HELD, 'counted']);
});

test('every artifact must be the one GitHub records for this exact run, or nothing is reported', async (t) => {
    const files = { J1: await dispatchFiles('J1') }, REFUSED = 'artifact-differs-from-github-record', unusable = 'github-artifact-record-unusable';
    // A download changed in one byte, repacked with a consistent forged disposition, swapped, cut short, missing or not a file.
    const forge = async ({ at, artifacts }) => {
        const name = 'nightly-coaching-J1-128-1', d = JSON.parse(artifacts[name]['nightly-coaching-disposition.json']);
        await fs.writeFile(at('zips', `${name}.zip`), zipOf({ 'nightly-coaching-disposition.json': JSON.stringify({ ...d, legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } }) }));
    };
    const zip = (name, edit) => async ({ at, zips }) => { await fs.rm(at('zips', `${name}.zip`)); const bytes = edit(Buffer.from(zips[name]), zips); if (bytes) await fs.writeFile(at('zips', `${name}.zip`), bytes); };
    for (const [refused, tamper, name = REVIEW('J1')] of [
        [REFUSED, forge, 'nightly-coaching-J1-128-1'],
        ...[REPORT, REVIEW('J1'), 'nightly-plan-128-1'].map((name) => [REFUSED, zip(name, (b) => { b[b.length - 30] ^= 1; return b; }), name]),
        [REFUSED, zip(REVIEW('J1'), (b) => b.subarray(1))],
        [REFUSED, zip(REVIEW('J1'), (b, zips) => zips[REPORT])],
        ...[REPORT, REVIEW('J1'), 'nightly-coaching-J1-128-1'].map((name) => ['artifact-zip-missing', zip(name, () => null), name]),
        ['artifact-zip-missing', async ({ at }) => { const f = at('zips', `${REVIEW('J1')}.zip`); await fs.rename(f, at('elsewhere')); await fs.symlink(at('elsewhere'), f); }],
    ]) { const x = await report(t, files, { tamper }); assert.deepEqual([x.refused, x.name], [refused, name]); }
    // A folder someone already unpacked is not a download, so it is never read.
    const unpacked = await report(t, files, { tamper: async ({ at }) => { await fs.rm(at('zips'), { recursive: true }); await fs.rename(at('run'), at('zips')); } });
    assert.equal(unpacked.refused, 'artifact-zip-missing');
    // GitHub's record is missing, or is for another run, attempt, version, branch, workflow or repository.
    const other = { full_name: 'someone/speaksharp' };
    for (const run of [{ id: 127 }, { run_attempt: 2 }, { head_sha: 'x' }, { status: 'in_progress' }, { head_branch: 'other' }, { path: '.github/workflows/other.yml' }, { repository: other }, { head_repository: other }])
        assert.equal((await report(t, files, { record: { run } })).refused, 'github-has-another-run', JSON.stringify(run));
    for (const [artifact, refused] of [[{ digest: undefined }, unusable], [{ digest: 'sha256:x' }, unusable], [{ digest: `sha256:${'0'.repeat(64)}` }, REFUSED],
        [{ workflow_run: undefined }, unusable], [{ workflow_run: { id: 127, head_sha: orchestrationSha } }, unusable], [{ workflow_run: { id: 128, head_sha: 'c'.repeat(40) } }, unusable], [{ name: 'nightly-../x' }, unusable]])
        assert.equal((await report(t, files, { record: { artifact: (a) => (a.name === REVIEW('J1') ? { ...a, ...artifact } : a) } })).refused, refused, JSON.stringify(artifact));
    assert.equal((await report(t, files, { record: { list: (l) => [...l, l[0]] } })).refused, unusable, 'the same name twice');
    assert.equal((await report(t, files, { record: { list: () => [] } })).refused, unusable);
    // An artifact beyond GitHub's first page still counts; one that GitHub lists and the download lacks is named.
    const filler = Array.from({ length: 120 }, (_, i) => ({ name: `unrelated-${i}` }));
    assert.equal((await report(t, files, { record: { list: (l) => [...filler, ...l] } })).states.J1, 'counted');
    const late = await report(t, files, { record: { list: (l) => [...filler, ...l, { ...l[0], name: 'nightly-late-128-1' }] } });
    assert.deepEqual([late.refused, late.name], ['artifact-zip-missing', 'nightly-late-128-1']);
    // GitHub's own bytes for an artifact, when they are no zip at all.
    const noZip = await report(t, files, { tamper: async ({ at, zips }) => { zips[REPORT] = Buffer.from('not a zip'); await fs.writeFile(at('zips', `${REPORT}.zip`), zips[REPORT]); } });
    assert.deepEqual([noZip.refused, noZip.name], ['artifact-zip-unreadable', REPORT]);
    const { input } = await report(t, files);
    assert.equal((await finalizedNightlyReport({ ...input, readGithub: async () => { throw new Error('no token'); } })).refused, 'github-record-unavailable');
    assert.equal((await finalizedNightlyReport({ ...input, readGithub: undefined })).refused, 'github-record-unavailable');
    // GitHub's own copy, whole and verified, whose report is another run's, another version's or not what the other artifacts give.
    const rewrite = (edit) => (a) => { const o = JSON.parse(a[REPORT]['nightly-journey-report.json']); edit(o); return { ...a, [REPORT]: { 'nightly-journey-report.json': JSON.stringify(o) } }; };
    for (const [refused, atGithub] of [
        ['original-report-missing', (a) => ({ ...a, [REPORT]: { 'other.json': '{}' } })],
        ['original-report-missing', (a) => ({ ...a, [REPORT]: { 'nightly-journey-report.json': 'not json' } })],
        ['original-report-not-this-run', rewrite((o) => { o.binding.runId = '127'; })],
        ['original-report-not-this-run', rewrite((o) => { o.binding.attempt = 2; })],
        ['original-report-not-this-run', rewrite((o) => { o.binding.orchestrationSha = 'c'.repeat(40); })],
        ['original-report-not-this-run', rewrite((o) => { delete o.selection.planDigest; })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { o.binding.servedSha = 'c'.repeat(40); })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { o.selection.planDigest = 'c'.repeat(64); })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { o.selection.verdict = 'PASS'; })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { o.selection.invalid.pop(); })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { o.selection.parents['J1.a'].status = 'FAIL'; })],
        ['artifacts-do-not-give-the-original-result', rewrite((o) => { const [first] = Object.keys(o.selection.subtests); o.selection.subtests[first].status = 'FAIL'; })],
    ]) assert.equal((await report(t, files, { atGithub })).refused, refused);
    // Applying the answers may change the legs they settle and nothing else.
    for (const edit of [(s) => { s.parents['J3.b'].status = 'PASS'; }, (s) => { s.subtests[Object.keys(s.subtests)[0]].status = 'FAIL'; }, (s) => { s.invalid = []; }]) {
        const makeReport = async (x) => { const r = await reportFromHostedArtifacts(x); if (x.signedAnswer) edit(r.selection); return r; };
        assert.equal((await report(t, files, { makeReport })).refused, 'more-than-the-signed-legs-changed');
    }
});

test('the command writes one new folder, names every digest it used, changes nothing it read, and prints only fixed sentences', async (t) => {
    const { at, input, finalized } = await report(t, { J1: await dispatchFiles('J1'), 'J3.a': await dispatchFiles('J3.a') });
    const { kept, ...digests } = finalized.signatures.J1.sha256, signedFile = (name) => fs.readFile(at('signed', REVIEW('J1'), `${REVIEW_SUITES.J1}.${name}`));
    assert.deepEqual([finalized.schema, finalized.binding], ['nightly-finalized-report/v1', binding]);
    assert.equal(kept, JSON.parse(await fs.readFile(at('signed', REVIEW('J1'), 'manifest.json'))).pairSha256);
    for (const [key, name] of Object.entries({ receipt: 'receipt.json', readback: 'readback-verdicts.json', worksheet: 'human-worksheet.md' })) assert.equal(digests[key], sha(await signedFile(name)), key);
    for (const { name, sha256 } of finalized.artifacts) assert.equal(sha256, sha(await fs.readFile(at('zips', `${name}.zip`))), name);
    const tree = async () => JSON.stringify(await Promise.all((await fs.readdir(at(), { recursive: true })).sort().filter((f) => !f.startsWith('out')).map(async (f) => [f, (await fs.stat(at(f))).isFile() ? sha(await fs.readFile(at(f))) : null])));
    const before = await tree();
    // Its own temp folder, so what is left in it is only this command's.
    await Promise.all([fs.mkdir(at('out')), fs.mkdir(at('out-temp'))]);
    const run = (out, more = {}) => main(Object.entries({ run: '128', zips: input.zips, signed: input.signed, out, ...more }).flatMap(([k, v]) => [`--${k}`, v]), input);
    const saved = [process.stdout.write, process.stderr.write], env = { GH_TOKEN: process.env.GH_TOKEN, TMPDIR: process.env.TMPDIR };
    process.stdout.write = () => true; process.stderr.write = () => true; delete process.env.GH_TOKEN; process.env.TMPDIR = at('out-temp');
    let codes;
    try {
        codes = [await run(at('out', 'final')), await run(at('out', 'final')), await run(at('zips', 'x')), await run(at('signed', 'x')), await run(at('out', 'y'), { run: '129' }), await run(at('out', 'y'), { zips: at('nowhere') }), await main([]),
            await main(['--run', '128', '--zips', input.zips, '--signed', input.signed, '--out', at('out', 'y')])]; // no token, so no record from GitHub
    } finally { [process.stdout.write, process.stderr.write] = saved; for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    assert.deepEqual(codes, [1, 78, 78, 78, 78, 78, 78, 78]);
    assert.deepEqual(await fs.readdir(at('out')), ['final']);
    assert.deepEqual(JSON.parse(await fs.readFile(at('out', 'final', 'nightly-finalized-report.json'), 'utf8')), JSON.parse(JSON.stringify(finalized)));
    assert.deepEqual([await tree(), await fs.readdir(at('out-temp'))], [before, []], 'nothing that was read has changed, and no unpacked copy is left');
    assert.equal(await readSignedReview({ root: at('run'), signed: input.signed, dispatch: 'J3.b', binding, disposition: { humanReview: 'd'.repeat(64) } }), null);
    finalized.signatures = { J1: { state: 'planted words', legs: { 'J1.a': 'planted' } }, planted: { state: 'counted', legs: {} }, 'J3.a': { state: 'counted', legs: { 'J3.a': 'planted', planted: 'PASS' } } };
    assert.doesNotMatch(renderFinalizedSummary(finalized), /planted/);
    assert.ok(Object.values(STATES).every((s) => /^[a-zA-Z ,:'-]+$/.test(s)));
});

test('with the real finalizer, signed answers count for all three legs, a hand-edited flag does not, and an answer it rejects holds', async (t) => {
    const real = { finalize: runFinalizer }, HOLD = (rows) => rows.map((r) => (r.step === 'session PDF' ? { ...r, verdict: 'HOLD' } : r));
    const signed = { J1: await dispatchFiles('J1', real), 'J3.a': await dispatchFiles('J3.a', real) };
    for (const [dispatch, { signed: files }] of Object.entries(signed)) assert.deepEqual(JSON.parse(files[`${REVIEW_SUITES[dispatch]}.final.json`]).errors, [], dispatch);
    const good = await report(t, signed, real);
    assert.deepEqual(good.statuses, { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J3.a': 'PASS' });
    const edited = await J1(t, { ...real, receipt: { rows: HOLD }, disposition: (d) => ({ ...d, diagnostics: signed.J1.disposition.diagnostics }), final: (f) => ({ ...f, automatedRowsAllPass: true }) }, real);
    assert.deepEqual([both(edited.statuses), edited.states.J1], [HELD, 'signed-result-differs']);
    const blank = await J1(t, { ...real, answers: {} }, real);
    assert.deepEqual([both(blank.statuses), blank.states.J1], [HELD, 'answers-not-finalized']);
});

test('the artifact verifier returns only exact-run bytes in its own copy and refuses an unavailable or foreign run', async (t) => {
    const { verifiedRunArtifacts } = require('../verified-run-artifacts.cjs');
    const { at, input, original } = await report(t, { J1: await dispatchFiles('J1') });
    const verified = await verifiedRunArtifacts(input);
    assert.equal(verified.headSha, orchestrationSha);
    assert.notEqual(verified.root, at('run'));
    try {
        assert.deepEqual(await fs.readFile(path.join(verified.root, REPORT, 'nightly-journey-report.json')),
            Buffer.from(JSON.stringify(original)));
        assert.equal(verified.artifacts.some(a => a.name === 'unrelated-128'), false);
        for (const a of verified.artifacts) assert.equal(a.sha256, sha(await fs.readFile(at('zips', a.name + '.zip'))));
    } finally { await fs.rm(verified.root, { recursive: true, force: true }); }
    const invalid = { zips: at('never-read'), runId: '128' };
    assert.deepEqual(await verifiedRunArtifacts({ ...invalid, readGithub: async () => { throw new Error('offline'); } }),
        { refused: 'github-record-unavailable' });
    assert.deepEqual(await verifiedRunArtifacts({ ...invalid, readGithub: async () => ({ id: 129, run_attempt: 1 }) }),
        { refused: 'github-has-another-run' });
});
