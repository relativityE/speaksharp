"use strict";
// Each planned row of J1.a, J1.b, J1.d, J4.a, J5.c and J6 gets its own result from the checks its leg's own run made, or a named reason
// why it has none (planned-checks.cjs). The results are evidence beside the verdict: closed letters, closed reasons, reviewed ids, and nothing else.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const P = require('../planned-checks.cjs');
const { SELECTION_PLAN: { rowsForLeg } } = require('../receipt-subtests.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { REQUIRED_PRODUCT_STEPS, ROW_ALLOWLIST, readDiagnostics, rowDiagnostics } = require('../coaching-row-allowlist.cjs');
const { publishOrdinary } = require('../hosted-ordinary-cli.cjs');
const { J5C_ISOLATED_ROWS } = require('../collect-hosted-browser-dispositions.cjs');
const { DISPOSITION_ROOM, withEvidence } = require('../disposition-room.cjs');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
const { renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');

const servedSha = 'b'.repeat(40), orchestrationSha = 'a'.repeat(40);
const J1 = 'open-mic-first-session', J3A = 'focus-points-session';
const stepsOf = (leg) => [...new Set(rowsForLeg(leg).flatMap((row) => P.sourcesOf(leg, row)))];
const scored = (suite, legs, change = {}) => [{ suite, assertions: [...new Set(legs.flatMap(stepsOf))].flatMap((step) => [change[step] ?? 'PASS'].flat().map((verdict) => ({ assertion: step, verdict }))) }];
const J1_LEGS = ['J1.a', 'J1.b'];
const j1 = (change) => P.dispatchChecks({ dispatchId: 'J1', suites: scored(J1, J1_LEGS, change) });
const at = (leg, checks, row) => checks[leg][rowsForLeg(leg).indexOf(row)];

test('the module lists all 23 legs and all 305 of their planned rows: 101 of J1.a, J1.b, J3.a and J3.b mapped to receipt steps, 37 scored by J8 own mapping, 134 their own receipt rows, 33 on facts of the trial and local-stack receipts', () => {
    assert.deepEqual(P.LEGS, ['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J1.e', 'J1.f', 'J2', 'J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c', 'J7.d', 'J8.a', 'J8.b', 'J8.c', 'J9.a']);
    assert.deepEqual(P.LEGS.map((l) => rowsForLeg(l).length), [17, 15, 8, 28, 7, 5, 8, 36, 33, 14, 16, 8, 11, 15, 14, 7, 7, 6, 5, 13, 19, 5, 8]);
    assert.ok(P.MAPPED_LEGS.every((leg) => rowsForLeg(leg).every((row) => P.sourcesOf(leg, row).length > 0 || P.unavailableReason(leg, row))));
    assert.deepEqual(P.UNAVAILABLE, {
        'J1.f': { 'start-press-budget': 'leg-never-records', 'no-cloud-stt': 'leg-never-records' }, 'J7.d': { 'start-press-budget': 'leg-never-records', 'no-cloud-stt': 'leg-never-records' },
        'J2': { 'deployed-webhook-ready': 'release-proof-only' } });
    assert.deepEqual(Object.keys(P.ISOLATED_ROWS), [...J5C_ISOLATED_ROWS]);
});

test('a trial or local-stack row rests on its own named facts: each fact moves only its rows, and an unrecorded or unknown one never passes', () => {
    for (const leg of P.FACT_LEGS) {
        const factsOf = (row) => P.FACT_ROWS[leg][row.split(':')[1]], names = [...new Set(rowsForLeg(leg).flatMap(factsOf))];
        const clean = Object.fromEntries(names.map((name) => [name, 'PASS'])), read = (facts) => P.factChecks(leg, facts);
        rowsForLeg(leg).forEach((row, i) => assert.deepEqual(read(clean)[i], P.unavailableReason(leg, row) ? { result: 'NOT_PROVEN', reason: P.unavailableReason(leg, row) } : { result: 'PASS' }, `${leg} ${row}`));
        for (const name of names) for (const [value, result] of [['FAIL', 'FAIL'], ['NOT RUN', 'NOT_PROVEN'], ['HOLD', 'NOT_PROVEN'], [true, 'NOT_PROVEN'], [undefined, 'NOT_PROVEN']]) {
            read({ ...clean, [name]: value }).forEach((r, i) => assert.equal(r.result, factsOf(rowsForLeg(leg)[i]).includes(name) ? result : read(clean)[i].result, `${leg} ${name} ${value}`));
        }
        for (const nothing of [undefined, null, [], 'PASS', {}, Object.create(clean)]) assert.ok(read(nothing).every((r) => r.result === 'NOT_PROVEN'), leg);
    }
    // A cleanup or a second sign-in alone never says whose account it was.
    assert.deepEqual(P.FACT_ROWS['J1.e']['owner-bound'], ['ownerBound', 'cleanup']);
    assert.deepEqual(P.FACT_ROWS.J2['owner-bound'], ['owner_bound', 'sign_in_again']);
    // Every fact is something its leg really records: J2 and J9.a by their journeys' required steps, J1.e by the runner's own labels.
    const { REQUIRED_STEPS } = require('../../../../tests/billing/user-journey/journeySteps.mjs');
    for (const [leg, journey] of [['J2', 'conversion'], ['J9.a', 'paid_account_kept']]) assert.ok(Object.values(P.FACT_ROWS[leg]).flat().every((step) => REQUIRED_STEPS[journey].includes(step)), leg);
    const { FACT_STEPS } = require('../hosted-trial-browser-cli.cjs');
    assert.deepEqual([...new Set(Object.values(P.FACT_ROWS['J1.e']).flat())].sort(), Object.keys(FACT_STEPS).sort());
});

test('J3: every check has its own result, one step moves only its own rows, and J3 is still judged on its strict leg verdict', () => {
    for (const [dispatchId, suite] of [['J3.a', 'focus-points-session'], ['J3.b', 'focus-points-partial']]) {
        const steps = [...new Set(Object.values(P.RECEIPT_STEPS[dispatchId]).flat())];
        const run = (over = {}) => P.dispatchChecks({ dispatchId, suites: [{ suite,
            assertions: steps.flatMap((assertion) => (over[assertion] ?? ['PASS']).map((verdict) => ({ assertion, verdict }))) }] });
        assert.deepEqual(Object.keys(run()), [dispatchId]);
        const row = rowsForLeg(dispatchId).findIndex((r) => r.endsWith(':same-target-numeric')), NUMERIC = 'saved and displayed comparison numbers match';
        assert.ok(row >= 0 && steps.includes('no repeat comparison is shown or stored without a target') === false);
        assert.deepEqual(P.sourcesOf(dispatchId, rowsForLeg(dispatchId)[row]), [NUMERIC]);
        assert.ok(run()[dispatchId].every((r) => r.result === 'PASS'));
        assert.equal(P.readChecks(dispatchId, P.publishedChecks(run()))[dispatchId][row].result, 'PASS');
        for (const [verdicts, result, reason] of [[['FAIL'], 'FAIL', 'check-failed'], [['HOLD'], 'NOT_PROVEN', 'check-held'], [[], 'NOT_PROVEN', 'row-not-recorded'], [['PASS', 'PASS'], 'NOT_PROVEN', 'row-recorded-more-than-once']]) {
            for (const step of steps) run({ [step]: verdicts })[dispatchId].forEach((r, i) => {
                const rests = P.sourcesOf(dispatchId, rowsForLeg(dispatchId)[i]).includes(step);
                assert.deepEqual([r.result, r.reason], rests ? [result, reason] : ['PASS', undefined], `${dispatchId} ${step} ${reason}`);
            });
        }
        // The receipt's reason for having no numbers opens that one row by name, in the job and in the report. It never replaces a recorded result.
        const noted = (numericNotComparable, over) => P.dispatchChecks({ dispatchId, suites: [{ suite, numericNotComparable,
            assertions: steps.flatMap((assertion) => (over && assertion === NUMERIC ? over : assertion === NUMERIC ? [] : ['PASS']).map((verdict) => ({ assertion, verdict }))) }] });
        for (const why of P.NOT_COMPARABLE_REASONS) {
            const checks = noted(why), open = { result: 'NOT_PROVEN', reason: why, from: 'comparison-numbers-match' };
            checks[dispatchId].forEach((r, i) => assert.deepEqual(r, i === row ? open : { result: 'PASS' }));
            assert.deepEqual(P.readChecks(dispatchId, P.publishedChecks(checks))[dispatchId][row], open);
            assert.equal(noted(why, ['FAIL'])[dispatchId][row].result, 'FAIL');
            assert.equal(noted(why, ['HOLD'])[dispatchId][row].reason, 'check-held');
        }
        for (const planted of ['planted', '', null, 1, {}]) assert.equal(noted(planted)[dispatchId][row].reason, 'row-not-recorded', String(planted));
        assert.equal(P.ROW_VERDICT_LEGS.includes(dispatchId), false);
    }
});

test('J1: a row is PASS only when every check it rests on is PASS, and one check moves only its own rows', () => {
    const clean = j1();
    assert.ok(J1_LEGS.every((leg) => clean[leg].every((r) => r.result === 'PASS')));
    const failed = j1({ 'session PDF': 'FAIL', 'coaching rendered': 'HOLD', 'next Start': [] });
    assert.deepEqual(at('J1.a', failed, rowsForLeg('J1.a').find((r) => r.endsWith(':pdf-owner-take'))), { result: 'FAIL', reason: 'check-failed', from: 'session-pdf' });
    const moved = J1_LEGS.flatMap((leg) => rowsForLeg(leg).filter((row) => at(leg, failed, row).result !== 'PASS').map((row) => [leg, row]));
    assert.ok(moved.length >= 4 && moved.every(([leg, row]) => P.sourcesOf(leg, row).some((s) => ['session PDF', 'coaching rendered', 'next Start'].includes(s))));
    assert.equal(at('J1.b', failed, rowsForLeg('J1.b').find((r) => r.endsWith(':next-start'))).reason, 'row-not-recorded');
    for (const [verdict, result, reason] of [['HOLD', 'NOT_PROVEN', 'check-held'], ['EXTERNAL', 'NOT_PROVEN', 'provider-unavailable'], ['HUMAN', 'NOT_PROVEN', 'human-check-open'], ['planted', 'NOT_PROVEN', 'check-held'], [['PASS', 'FAIL'], 'FAIL', 'check-failed'], [['PASS', 'HOLD'], 'NOT_PROVEN', 'check-held']])
        assert.deepEqual(at('J1.a', j1({ 'session PDF': verdict }), rowsForLeg('J1.a').find((r) => r.endsWith(':pdf-owner-take'))), { result, reason, from: 'session-pdf' }, String(verdict));
    // The coached assessment out of 100 is a distinct assertion, not inferred from visible coaching.
    const presentation = rowsForLeg('J1.a').find(r => r.endsWith(':open-mic-review-presentation'));
    const score = 'a coached take shows its score out of 100';
    assert.ok(P.sourcesOf('J1.a', presentation).includes(score));
    assert.equal(at('J1.a', j1(), presentation).result, 'PASS');
    for (const [verdict, result, reason] of [
        [[], 'NOT_PROVEN', 'row-not-recorded'], ['HOLD', 'NOT_PROVEN', 'check-held'],
        ['FAIL', 'FAIL', 'check-failed'], [['PASS', 'PASS'], 'NOT_PROVEN', 'row-recorded-more-than-once'],
    ]) {
        assert.deepEqual(at('J1.a', j1({ [score]: verdict }), presentation),
            { result, reason, from: 'coached-score-out-of-100' });
    }
    // No suite, a repeated suite or another suite proves nothing.
    const one = scored(J1, J1_LEGS);
    for (const suites of [undefined, [], [...one, ...one], [{ ...one[0], suite: J3A }], [{ suite: J1, assertions: 'x' }]])
        assert.ok(P.dispatchChecks({ dispatchId: 'J1', suites })['J1.a'].every((r) => r.reason === 'row-not-recorded'));
    assert.deepEqual(P.dispatchChecks({ dispatchId: 'J4.a', suites: one }), {});
});

test('a published leg is read back exactly, and anything the writer could not have written makes every row NOT_PROVEN', () => {
    const published = P.publishedChecks(j1({ 'session PDF': 'FAIL', 'coaching rendered': 'HOLD' }));
    assert.deepEqual(P.publishedChecks(P.readChecks('J1', published)), published);
    const pdf = rowsForLeg('J1.a').findIndex((r) => r.endsWith(':pdf-owner-take')), w = published['J1.a'].why.findIndex(([i]) => i === pdf);
    const bad = {
        'a row short': (v) => { v.rows = v.rows.slice(1); }, 'a letter that is no result': (v) => { v.rows = v.rows.replace('F', 'X'); }, 'rows as a list': (v) => { v.rows = [...v.rows]; },
        'an unlisted reason': (v) => { v.why[w][1] = 'planted words'; }, 'a numeric string under reason': (v) => { v.why[w][1] = '4111111111111111'; }, 'a slug under reason': (v) => { v.why[w][1] = 'planted-slug'; },
        'a check id reviewed for another row': (v) => { v.why[w][2] = 'coaching-rendered'; }, 'a slug as the check id': (v) => { v.why[w][2] = 'planted-slug'; }, 'a fourth value': (v) => { v.why[w].push('x'); },
        'a reason for a row that passed': (v) => { v.why.unshift([v.rows.indexOf('P'), 'check-held']); }, 'a missing reason': (v) => { v.why.pop(); }, 'a repeated reason': (v) => { v.why.push(v.why[0]); },
        'a turned letter': (v) => { v.rows = v.rows.replace('F', 'P'); }, 'an extra key': (v) => { v.note = 1; }, 'reasons that are no list': (v) => { v.why = {}; },
    };
    for (const [name, change] of Object.entries(bad)) {
        const v = structuredClone(published); change(v['J1.a']);
        const read = P.readChecks('J1', v);
        assert.ok(read['J1.a'].every((r) => r.result === 'NOT_PROVEN' && r.reason === 'results-not-published'), name);
        assert.ok(read['J1.b'].some((r) => r.result === 'PASS'), `${name}: the other leg keeps its own`);
    }
    for (const v of [undefined, null, 'x', {}, { 'J1.a': published['J1.a'] }, { ...published, 'J3.a': published['J1.a'] }])
        assert.ok(Object.values(P.readChecks('J1', v)).flat().every((r) => r.reason === 'results-not-published'), 'legs of another dispatch, or missing legs, refuse the field');
    const bare = P.readChecks('J1', P.bareChecks(published));
    assert.deepEqual(bare['J1.a'].map((r) => r.result), P.readChecks('J1', published)['J1.a'].map((r) => r.result));
    assert.equal(bare['J1.a'][pdf].reason, 'reason-not-published');
});

/** One ordinary leg as its own job publishes it, from its scored rows. */
const ORDINARY = (leg, change = {}) => {
    const suites = DISPATCHES.find((d) => d.id === leg).suites, [suite] = Object.keys(suites);
    const assertions = REQUIRED_PRODUCT_STEPS.get(suite).flatMap((step, i) => [change[rowsForLeg(leg)[i]] ?? 'PASS'].flat().map((verdict) => ({ assertion: step, verdict })));
    return publishOrdinary({ admitted: true, executed: true, stop: null, legs: { [leg]: { outcome: assertions.every((a) => a.verdict === 'PASS') ? 'PASS' : 'HOLD' } }, telemetryVerified: true, suites: [{ suite, assertions }] }, leg);
};
const read = (leg, d, isolated) => P.ordinaryChecks(leg, { rows: d.rows[leg], diagnostics: d.diagnostics, isolated });

test('an ordinary leg: each row is its own receipt row; a held, absent or refused one names why, and the leg\'s verdict is never used', () => {
    for (const leg of P.ORDINARY_LEGS.filter((l) => l !== 'J5.c')) assert.ok(read(leg, ORDINARY(leg)).every((r) => r.result === 'PASS'), leg);
    const ids = rowsForLeg('J4.a');
    const d = ORDINARY('J4.a', { [ids[0]]: 'FAIL', [ids[1]]: 'HOLD', [ids[2]]: [], [ids[3]]: ['PASS', 'HOLD'], [ids[4]]: ['PASS', 'FAIL'], [ids[5]]: 'EXTERNAL', [ids[6]]: 'HUMAN' });
    assert.deepEqual(read('J4.a', d).slice(0, 8).map((r) => [r.result, r.reason]), [['FAIL', 'check-failed'], ['NOT_PROVEN', 'check-held'], ['NOT_PROVEN', 'row-not-recorded'], ['NOT_PROVEN', 'check-held'],
        ['FAIL', 'check-failed'], ['NOT_PROVEN', 'provider-unavailable'], ['NOT_PROVEN', 'human-check-open'], ['PASS', undefined]]);
    // A leg that says PASS with no rows of its own proves nothing.
    assert.ok(P.ordinaryChecks('J4.a', { rows: {}, legs: { 'J4.a': 'PASS' } }).every((r) => r.reason === 'row-not-recorded'));
    assert.ok(P.ordinaryChecks('J4.a').every((r) => r.reason === 'row-not-recorded'));
    assert.equal(P.ordinaryChecks('J4.a', { rows: {}, diagnostics: null })[0].reason, 'results-not-published');
    assert.equal(P.ordinaryChecks('J4.a', { rows: {}, diagnostics: { byOwner: { 'J4.a': { notPassing: [], truncated: 2 } }, unlisted: 0 } })[0].reason, 'reason-not-published');
    for (const v of ['planted', 'pass', 1, null]) assert.equal(P.ordinaryChecks('J4.a', { rows: { [ids[0]]: v } })[0].result, 'NOT_PROVEN');
});

const suitesOf = (id) => DISPATCHES.find((d) => d.id === id).suites;
test('row diagnostics are read back only when the writer could have produced them for that dispatch', () => {
    const suites = suitesOf('J3.b'), o = { allowlist: ROW_ALLOWLIST, dispatchSuites: suites };
    const row = (assertion, verdict, more = {}) => ({ assertion, verdict, ...more });
    const written = rowDiagnostics([{ suite: 'focus-points-partial', assertions: [row('marker timing vs audio', 'FAIL', { failureKind: 'marker-late', latePoints: [{ point: 3, band: '1-to-3s' }], focusArrival: 'focus-controller-no-arrival-samples' }),
        row('coaching prompt binding', 'HOLD', { holdCodes: ['first:saved_inputs_missing'] }),
        row('no repeat comparison is shown or stored without a target', 'HOLD', { failCodes: ['panel_not_settled', 'panel:not_settled'] }),
        row('session saved', 'FAIL'), row('session saved', 'FAIL'), row('unmapped', 'FAIL')] }], { dispatchSuites: suites });
    assert.equal(written.byOwner['J3.b'].notPassing.length, 5);
    assert.deepEqual(readDiagnostics(written, o), written);
    const change = (f) => { const v = structuredClone(written); f(v, v.byOwner['J3.b'].notPassing); return readDiagnostics(v, o); };
    const bad = {
        'another leg\'s name': (v) => { v.byOwner['J3.a'] = v.byOwner['J3.b']; delete v.byOwner['J3.b']; }, 'an id of another suite': (_, r) => { r[3].id = 'pdf-owner-take'; },
        'a slug id': (_, r) => { r[3].id = 'planted-slug-id'; }, 'a verdict word': (_, r) => { r[3].verdict = 'PASS'; }, 'an unlisted code': (_, r) => { r[2].codes = ['planted']; },
        'a number under a code': (_, r) => { r[2].codes = [4111]; }, 'another row\'s code': (_, r) => { r[2].codes = ['well:FAIL']; }, 'codes on a row that has none': (_, r) => { r[3].codes = ['panel_not_settled']; },
        'an unlisted hold code': (_, r) => { r[1].holdCodes = ['first:planted']; }, 'a late band': (_, r) => { r[0].latePoints[0].band = '2.31s'; }, 'an extra field': (_, r) => { r[0].detail = 'x'; },
        'a cause on a repeated row': (_, r) => { r.push(structuredClone(r[2])); }, 'a count that is no count': (v) => { v.unlisted = '3'; }, 'an extra top field': (v) => { v.note = 1; },
        'too many rows': (_, r) => { while (r.length <= 20) r.push({ id: 'session-saved', verdict: 'FAIL' }); }, 'a null row': (_, r) => { r.push(null); }, 'an owner that is no list': (v) => { v.byOwner['J3.b'] = []; },
    };
    for (const [name, f] of Object.entries(bad)) assert.equal(change(f), null, name);
    for (const v of [null, 1, 'x', [], {}, { byOwner: null, unlisted: 0 }]) assert.equal(readDiagnostics(v, o), null);
    assert.equal(readDiagnostics(written, { allowlist: ROW_ALLOWLIST, dispatchSuites: suitesOf('J1') }), null, 'wrong suite');
});

test('J5.c: its two own-stack rows take only their own check\'s result, on that stack\'s proven teardown', () => {
    const ids = rowsForLeg('J5.c'), held = Object.fromEntries(Object.keys(P.ISOLATED_ROWS).map((id) => [id, 'HOLD']));
    const isolated = (o = {}, more = []) => [...Object.values(P.ISOLATED_ROWS).map((check) => ({ check, outcome: 'PASS', cleanupVerified: true, ...o })), ...more];
    const two = (list, change = held) => { const rows = read('J5.c', ORDINARY('J5.c', change), list); return Object.keys(P.ISOLATED_ROWS).map((id) => { const { result, reason } = rows[ids.indexOf(id)]; return reason ?? result; }); };
    assert.ok(read('J5.c', ORDINARY('J5.c', held), isolated()).every((r) => r.result === 'PASS'));
    assert.deepEqual(two(isolated({ outcome: 'FAIL' })), ['check-failed', 'check-failed']);
    assert.deepEqual(two(isolated({ outcome: 'HOLD' })), ['isolated-check-held', 'isolated-check-held']);
    assert.deepEqual(two(isolated({ cleanupVerified: false })), Array(2).fill('isolated-check-cleanup-unproven'));
    for (const none of [undefined, [], isolated({ outcome: 'NOT RUN' }), isolated({}, isolated())]) assert.deepEqual(two(none), Array(2).fill('isolated-check-not-run'));
    // The live run cannot stand in for them, even if its receipt claimed a PASS.
    assert.deepEqual(two([], {}), Array(2).fill('isolated-check-not-run'));
});

test('the report lists every planned row once, from this run\'s own files, and no verdict changes with them', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'planned-checks-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const binding = { runId: '126', attempt: 1, orchestrationSha, servedSha };
    const write = async (artifact, file, body) => { await fs.mkdir(path.join(root, artifact), { recursive: true }); await fs.writeFile(path.join(root, artifact, file), JSON.stringify(body)); };
    const report = () => reportFromHostedArtifacts({ root, binding });
    const empty = (await report()).supplemental.plannedChecks;
    assert.deepEqual(empty.tally, { planned: 305, PASS: 0, FAIL: 0, NOT_PROVEN: 305 });
    assert.ok(Object.values(empty.legs).flatMap(Object.values).every((r) => r.reason === 'leg-not-executed'));
    const j1Disposition = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, executedLegs: J1_LEGS, legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD' }, binding };
    const plannedChecks = P.publishedChecks(j1({ 'session PDF': 'FAIL' }));
    await write('nightly-coaching-J1-126-1', 'nightly-coaching-disposition.json', { ...j1Disposition, plannedChecks });
    const j4a = { ...ORDINARY('J4.a', { [rowsForLeg('J4.a')[3]]: 'HOLD' }), identity: { runId: '126', attempt: 1, orchestrationSha, servedSha, dispatchId: 'J4.a' } };
    await write('nightly-disposition-J4.a-126-1', 'nightly-disposition.json', j4a);
    const full = await report(), { legs, tally } = full.supplemental.plannedChecks;
    assert.equal(tally.planned, 305);
    assert.equal(full.journeys.find((j) => j.journey === 'J4').subtests[0].executed, true);
    assert.deepEqual(Object.values(legs['J4.a']).map((r) => r.reason ?? r.result), rowsForLeg('J4.a').map((_, i) => (i === 3 ? 'check-held' : 'PASS')));
    assert.ok(Object.values(legs['J6']).every((r) => r.reason === 'leg-not-executed'));
    assert.equal(tally.FAIL, 1);
    assert.equal(legs['J1.a'][rowsForLeg('J1.a').find((r) => r.endsWith(':pdf-owner-take'))].from, 'session-pdf');
    const summary = renderHostedNightlySummary(full);
    assert.match(summary, new RegExp(`${tally.PASS} of 305 passed on their own checks, 1 failed, ${tally.NOT_PROVEN} not proven`));
    assert.match(summary, /pdf-owner-take FAIL \(check-failed: session-pdf\)/);
    // Without the results, every verdict and count is the same.
    await write('nightly-coaching-J1-126-1', 'nightly-coaching-disposition.json', j1Disposition);
    const plain = await report();
    const strip = (r) => { const supplemental = { ...r.supplemental }; delete supplemental.plannedChecks; return { ...r, supplemental }; };
    assert.deepEqual(strip(full), strip(plain));
    assert.ok(Object.values(plain.supplemental.plannedChecks.legs['J1.a']).every((r) => r.reason === 'results-not-published'));
    // Another release's file supplies nothing, and an edited report prints nothing unlisted.
    await write('nightly-coaching-J1-126-1', 'nightly-coaching-disposition.json', { ...j1Disposition, binding: { ...binding, servedSha: 'c'.repeat(40) }, plannedChecks });
    assert.ok(Object.values((await report()).supplemental.plannedChecks.legs['J1.a']).every((r) => r.reason === 'leg-not-executed'));
    const row = rowsForLeg('J1.a')[0];
    const edited = structuredClone(full); edited.supplemental.plannedChecks.legs['J1.a'][row] = { result: 'planted words', reason: 'planted words', from: 'planted words' };
    assert.ok(!renderHostedNightlySummary(edited).includes('planted'));
});

test('every step a row rests on is a mapped row of that leg\'s suite, so a renamed step stops the module from loading', () => {
    for (const leg of Object.keys(P.RECEIPT_STEPS)) {
        const suite = Object.entries(DISPATCHES.find((d) => Object.values(d.suites ?? {}).flat().includes(leg)).suites)[0][0];
        for (const step of stepsOf(leg)) assert.ok(ROW_ALLOWLIST.get(suite).has(step), `${leg}: ${step}`);
    }
});

test('a disposition keeps every result when there is no room for the reasons, and never grows past what its readers accept', () => {
    const checks = P.publishedChecks(j1(Object.fromEntries(J1_LEGS.flatMap(stepsOf).map((step) => [step, 'HOLD'])))), forms = [checks, P.bareChecks(checks)];
    assert.deepEqual(withEvidence({ a: 1 }, { plannedChecks: forms, diagnostics: [null] }), { a: 1, plannedChecks: checks });
    const room = (n) => ({ pad: 'p'.repeat(DISPOSITION_ROOM - n) });
    assert.deepEqual(withEvidence(room(170), { plannedChecks: forms }), { ...room(170), plannedChecks: P.bareChecks(checks), evidenceLeftOut: 1 });
    assert.deepEqual(withEvidence(room(0), { plannedChecks: forms }), { ...room(0), evidenceLeftOut: 1 });
});

test('J1.a and J1.b pass in the report only with every planned row proven; nothing here can turn a leg green', () => {
    const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { REQUIRED } = require('../schedule-node-contract.cjs');
    const { provenRows } = require('./planned-rows-fixture.cjs');
    const binding = { runId: '901', attempt: 1, orchestrationSha, servedSha };
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: orchestrationSha, input: { runId: '901', attempt: 1, authorizedLegs: [...REQUIRED] } });
    assert.equal(plan.scope, 'full');
    const run = (leg, edit = {}) => buildHostedNightlyReport({ binding, plan, receipts: [{ binding, id: leg, scope: 'deployed-product', executed: true, outcome: 'PASS', cleanupVerified: true,
        reason: 'named-browser-check-observed', ...provenRows(leg), ...edit }] }).selection;
    for (const leg of P.ROW_VERDICT_LEGS) {
        const rows = provenRows(leg).plannedRows, [first] = Object.keys(rows);
        const with1 = (r) => ({ plannedRows: { ...rows, [first]: r } });
        assert.deepEqual(run(leg).parents[leg], { status: 'PASS', reason: 'evaluated-pass', launched: true });
        assert.ok(rowsForLeg(leg).every((r) => run(leg).subtests[`${leg}::${r}`].status === 'PASS'));
        // One row held or missing: the leg is not a PASS, and that row names why.
        const held = run(leg, with1({ result: 'NOT_PROVEN', reason: 'human-check-open' }));
        assert.deepEqual(held.parents[leg], { status: 'NOT_SET', reason: 'required-row-not-proven', launched: true });
        assert.deepEqual(held.subtests[`${leg}::${first}`], { status: 'NOT_SET', reason: 'human-check-open', launched: true });
        assert.equal(run(leg, with1({ result: 'FAIL', reason: 'check-failed' })).parents[leg].status, 'FAIL');
        // The leg's own PASS with no row results proves no row and is not enough.
        const alone = run(leg, { plannedRows: undefined });
        assert.equal(alone.parents[leg].status, 'NOT_SET');
        assert.equal(alone.subtests[`${leg}::${first}`].reason, 'results-not-published');
        // Rows never lift a leg its own verdict did not pass.
        assert.equal(run(leg, { outcome: 'HOLD' }).parents[leg].status, 'NOT_SET');
        assert.equal(run(leg, { outcome: 'FAIL' }).parents[leg].status, 'FAIL');
        assert.equal(run(leg, { cleanupVerified: false }).parents[leg].status, 'NOT_SET');
        // Results that are not exactly this leg's rows with listed values are not a receipt at all.
        const { [first]: _gone, ...short } = rows;
        assert.ok(_gone);
        for (const bad of [short, { ...rows, planted: { result: 'PASS' } }, with1({ result: 'PASS', reason: 'check-held' }).plannedRows, with1({ result: 'NOT_PROVEN' }).plannedRows,
            with1({ result: 'NOT_PROVEN', reason: 'planted words' }).plannedRows, with1({ result: 'planted' }).plannedRows, with1(null).plannedRows, null, [], 'x'])
            assert.equal(run(leg, { plannedRows: bad }).parents[leg].reason, 'no-receipt');
    }
    assert.equal(run('J4.a', { plannedRows: provenRows('J1.a').plannedRows }).parents['J4.a'].reason, 'no-receipt', 'no other leg may carry them');
});

test('J1\'s questions for a person stay apart from its automated rows: no row rests on one, and neither the coaching-quality one nor the optional one ever reads as a pass', async (t) => {
    const { foldRows } = require('../regression-run.cjs');
    const { selectionRecord } = require('../nightly-plan.cjs');
    const QUESTIONS = { 'human: coaching is about this speech': 'human-coaching-about-speech', 'human: spoken "uh" detected and saved (human speech)': 'human-uh-detected' };
    const recorded = [...ROW_ALLOWLIST.get(J1)].filter(([step]) => step.startsWith('human: ')).map(([step, { id }]) => [step, id]);
    assert.deepEqual(Object.fromEntries(recorded), QUESTIONS);
    assert.ok(J1_LEGS.flatMap(stepsOf).every((step) => !step.startsWith('human: ')));
    // Every automated check passed and both questions are open. A question not recorded whole still holds, and no automated row changes with them.
    const suites = scored(J1, J1_LEGS), open = Object.keys(QUESTIONS).map((assertion) => ({ assertion, verdict: 'HUMAN' }));
    const withOpen = [{ ...suites[0], assertions: [...suites[0].assertions, ...open] }];
    assert.equal(foldRows({ rows: withOpen[0].assertions.map(({ assertion, verdict }) => ({ step: assertion, verdict })) }).outcome, 'HOLD');
    assert.deepEqual(P.dispatchChecks({ dispatchId: 'J1', suites: withOpen }), P.dispatchChecks({ dispatchId: 'J1', suites }));
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'planned-human-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const binding = { runId: '127', attempt: 1, orchestrationSha, servedSha };
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: orchestrationSha, input: { runId: '127', attempt: 1 } });
    const write = async (artifact, file, body) => { await fs.mkdir(path.join(root, artifact), { recursive: true }); await fs.writeFile(path.join(root, artifact, file), JSON.stringify(body)); };
    await write('nightly-plan-127-1', 'nightly-plan.json', plan);
    const dispatchSuites = DISPATCHES.find((d) => d.id === 'J1').suites;
    const disposition = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, executedLegs: J1_LEGS, legs: { 'J1.a': 'HOLD', 'J1.b': 'HOLD' }, binding,
        plannedChecks: P.publishedChecks(P.dispatchChecks({ dispatchId: 'J1', suites: withOpen })), diagnostics: rowDiagnostics(withOpen, { dispatchSuites }) };
    await write('nightly-coaching-J1-127-1', 'nightly-coaching-disposition.json', disposition);
    const report = await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest }), checks = report.supplemental.plannedChecks;
    assert.ok(J1_LEGS.every((leg) => Object.values(checks.legs[leg]).every((r) => r.result === 'PASS')));
    assert.equal(checks.tally.PASS, 32, 'the questions are in no count');
    assert.deepEqual(checks.humanOpen, { 'J1.a': Object.values(QUESTIONS) });
    assert.deepEqual(P.humanOpen('J1.a', rowDiagnostics([{ suite: J1, assertions: [...open, { assertion: 'session PDF', verdict: 'HOLD' }] }], { dispatchSuites })), Object.values(QUESTIONS), 'a held check is no question');
    assert.deepEqual(J1_LEGS.map((leg) => report.selection.parents[leg].status), ['NOT_SET', 'NOT_SET']);
    const summary = renderHostedNightlySummary(report);
    assert.match(summary, /\*\*J1\.a, coaching quality, reviewed separately\*\*: human-coaching-about-speech\. It does not hold the leg, is not in the counts above, and is never a pass\./);
    assert.match(summary, /\*\*J1\.a, OPTIONAL NOT OBSERVED\*\*: human-uh-detected\. It does not hold the leg, is not in the counts above, and is never a pass\./);
    const onlyOptional = structuredClone(report); onlyOptional.supplemental.plannedChecks.humanOpen['J1.a'] = ['human-uh-detected'];
    assert.doesNotMatch(renderHostedNightlySummary(onlyOptional), /for a person to answer|coaching quality/);
    // Only reviewed question ids are printed, and refused diagnostics name none.
    const edited = structuredClone(report); edited.supplemental.plannedChecks.humanOpen['J1.a'] = ['planted words', 'session-pdf'];
    assert.doesNotMatch(renderHostedNightlySummary(edited), /planted|for a person to answer|coaching quality|OPTIONAL/);
    await write('nightly-coaching-J1-127-1', 'nightly-coaching-disposition.json', { ...disposition, diagnostics: { ...disposition.diagnostics, note: 1 } });
    assert.equal((await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest })).supplemental.plannedChecks.humanOpen, undefined);
});

test('missing, duplicate or malformed row results never stop the report and never pass J1.a or J1.b', async (t) => {
    const { selectionRecord } = require('../nightly-plan.cjs');
    const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'planned-malformed-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const binding = { runId: '128', attempt: 1, orchestrationSha, servedSha };
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: orchestrationSha, input: { runId: '128', attempt: 1 } });
    const write = async (artifact, file, text) => { await fs.mkdir(path.join(root, artifact), { recursive: true }); await fs.writeFile(path.join(root, artifact, file), text); };
    await write('nightly-plan-128-1', 'nightly-plan.json', JSON.stringify(plan));
    /** The report and its page from one J1 or J5.c file's exact text; any throw fails the test with the case's name. */
    const statuses = async (artifact, file, text, why) => {
        await write(artifact, file, text);
        const report = await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest }).catch((e) => assert.fail(`${why}: ${e.message}`));
        assert.ok(renderHostedNightlySummary(report).includes('### Planned checks, one by one'), why);
        assert.equal(report.supplemental.plannedChecks.tally.planned, 305, why);
        return report.selection.parents;
    };
    const held = rowDiagnostics([{ suite: J1, assertions: [{ assertion: 'session PDF', verdict: 'HOLD' }] }], { dispatchSuites: DISPATCHES.find((d) => d.id === 'J1').suites });
    const j1File = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, executedLegs: J1_LEGS, legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' }, binding,
        reason: 'scored-settled-receipts', plannedChecks: P.publishedChecks(j1()), diagnostics: held };
    const j1Report = (text, why) => statuses('nightly-coaching-J1-128-1', 'nightly-coaching-disposition.json', text, why);
    const whole = await j1Report(JSON.stringify(j1File), 'whole');
    assert.deepEqual(J1_LEGS.map((leg) => whole[leg].status), ['PASS', 'PASS']);
    const paths = (o, at = []) => (o !== null && typeof o === 'object' ? Object.keys(o).flatMap((k) => [[...at, k], ...paths(o[k], [...at, k])]) : []);
    const spoiled = (file, at, value) => { const copy = structuredClone(file), o = at.slice(0, -1).reduce((v, k) => v[k], copy); if (value === undefined) delete o[at.at(-1)]; else o[at.at(-1)] = value; return copy; };
    const VALUES = [undefined, null, 0, 'x', true, [null], { length: 17 }, { rows: null, why: [null] }];
    for (const at of [['plannedChecks'], ['diagnostics'], ...paths({ plannedChecks: j1File.plannedChecks, diagnostics: held })]) for (const value of VALUES) {
        const why = `${at.join('.')} = ${JSON.stringify(value)}`, parents = await j1Report(JSON.stringify(spoiled(j1File, at, value)), why);
        // Leaving out only the (empty) reasons is the short form a full file publishes; every other change to the results stops the pass.
        const shortForm = at.at(-1) === 'why' && value === undefined;
        if (at[0] === 'plannedChecks' && !shortForm) assert.notDeepEqual(J1_LEGS.map((leg) => parents[leg].status), ['PASS', 'PASS'], why);
    }
    // The same key twice, and a file cut short.
    const text = JSON.stringify(j1File);
    for (const [why, bad] of [['results given twice', text.replace('"diagnostics":', '"plannedChecks":{"J1.a":{"rows":"P"}},"diagnostics":')], ['a file cut short', text.slice(0, -5)], ['no object', 'null'], ['empty', '']])
        assert.notEqual((await j1Report(bad, why))['J1.a'].status, 'PASS', why);
    await j1Report(text, 'whole again');
    const j5c = { ...ORDINARY('J5.c', { [rowsForLeg('J5.c')[0]]: 'HOLD' }), identity: { runId: '128', attempt: 1, orchestrationSha, servedSha, dispatchId: 'J5.c' } };
    for (const at of [['rows'], ['diagnostics'], ...paths({ rows: j5c.rows, diagnostics: j5c.diagnostics })]) for (const value of VALUES)
        assert.notEqual((await statuses('nightly-disposition-J5.c-128-1', 'nightly-disposition.json', JSON.stringify(spoiled(j5c, at, value)), `J5.c ${at.join('.')} = ${JSON.stringify(value)}`))['J5.c'].status, 'PASS');
    // Two receipts for one leg count for nothing, whatever each says.
    const { provenRows } = require('./planned-rows-fixture.cjs');
    const receipt = { binding, id: 'J1.a', scope: 'deployed-product', executed: true, outcome: 'PASS', cleanupVerified: true, reason: 'named-browser-check-observed', ...provenRows('J1.a') };
    assert.equal(buildHostedNightlyReport({ binding, plan, receipts: [receipt] }).selection.parents['J1.a'].status, 'PASS');
    assert.equal(buildHostedNightlyReport({ binding, plan, receipts: [receipt, receipt] }).selection.parents['J1.a'].status, 'NOT_SET');
});

/** A run's directory, with its reviewed full plan, whose report is read the way the report job reads it. */
async function ingestion(t, runId) {
    const { selectionRecord } = require('../nightly-plan.cjs');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), `planned-guard-${runId}-`));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const binding = { runId, attempt: 1, orchestrationSha, servedSha };
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: orchestrationSha, input: { runId, attempt: 1 } });
    const write = async (artifact, file, body) => { await fs.mkdir(path.join(root, artifact), { recursive: true }); await fs.writeFile(path.join(root, artifact, file), JSON.stringify(body)); };
    await write(`nightly-plan-${runId}-1`, 'nightly-plan.json', plan);
    return {
        j1: (suites, over = {}) => write(`nightly-coaching-J1-${runId}-1`, 'nightly-coaching-disposition.json', { admitted: true, executed: true, qualification: 'nightly-only', stop: false,
            executedLegs: J1_LEGS, legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' }, binding, reason: 'scored-settled-receipts', plannedChecks: P.publishedChecks(P.dispatchChecks({ dispatchId: 'J1', suites })), ...over }),
        ordinary: (leg, body) => write(`nightly-disposition-${leg}-${runId}-1`, 'nightly-disposition.json', { ...body, identity: { runId, attempt: 1, orchestrationSha, servedSha, dispatchId: leg } }),
        report: async () => {
            const report = await reportFromHostedArtifacts({ root, binding, planDigest: plan.digest }), { legs } = report.supplemental.plannedChecks;
            const of = (leg, get) => rowsForLeg(leg).map(get);
            return { report, parent: (leg) => report.selection.parents[leg].status, rows: (leg) => of(leg, (row) => legs[leg][row].reason ?? legs[leg][row].result),
                selected: (leg) => of(leg, (row) => report.selection.subtests[`${leg}::${row}`].status) };
        },
    };
}

test('a leg that did not run gets no row credit from the receipt it shares with a leg that did', async (t) => {
    const run = await ingestion(t, '129');
    // J1 stopped before J1.b: its own steps are absent, and the checks it shares with J1.a (owner, budget, closed pages) all passed.
    const onlyB = stepsOf('J1.b').filter((step) => !stepsOf('J1.a').includes(step)), suites = scored(J1, J1_LEGS, Object.fromEntries(onlyB.map((step) => [step, []])));
    assert.ok(P.dispatchChecks({ dispatchId: 'J1', suites })['J1.b'].some((r) => r.result === 'PASS'), 'the shared receipt does hold passed checks');
    await run.j1(suites, { executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'HOLD' } });
    let r = await run.report();
    assert.deepEqual(new Set(r.rows('J1.b')), new Set(['no-own-evaluated-row']));
    assert.ok(r.selected('J1.b').every((s) => s === 'NOT_SET') && r.parent('J1.b') !== 'PASS');
    assert.ok(r.rows('J1.a').some((x) => x === 'PASS'), 'J1.a keeps its own');
    // Even a fully passed shared receipt, a leg named as not reached, the other leg missing, and a leg whose outcome cannot be read.
    for (const [over, leg, reason] of [[{ executedLegs: ['J1.a'] }, 'J1.b', 'no-own-evaluated-row'], [{ executedLegs: ['J1.a'], notReached: ['J1.b'] }, 'J1.b', 'not-reached-setup-dependency'],
        [{ executedLegs: ['J1.b'] }, 'J1.a', 'no-own-evaluated-row'], [{ legs: { 'J1.a': 'PASS', 'J1.b': 'planted' } }, 'J1.b', 'leg-not-executed']]) {
        await run.j1(scored(J1, J1_LEGS), over);
        r = await run.report();
        assert.deepEqual(new Set(r.rows(leg)), new Set([reason]), JSON.stringify(over));
        assert.ok(r.selected(leg).every((s) => s === 'NOT_SET') && r.parent(leg) !== 'PASS', JSON.stringify(over));
        assert.ok(r.rows(J1_LEGS.find((l) => l !== leg)).every((x) => x === 'PASS'));
    }
    // The report builder refuses the credit by itself too.
    const all = Object.fromEntries(J1_LEGS.map((l) => [l, rowsForLeg(l).map(() => ({ result: 'PASS' }))]));
    assert.deepEqual(P.plannedCheckReport(all, { legs: J1_LEGS, notExecuted: { 'J1.b': 'planted words' } }).tally, { planned: 32, PASS: 17, FAIL: 0, NOT_PROVEN: 15 });
});

test('a J1 check recorded more than once proves nothing, for every mapped step, and its leg does not pass', async (t) => {
    for (const step of new Set(J1_LEGS.flatMap(stepsOf))) {
        const checks = j1({ [step]: ['PASS', 'PASS'] });
        for (const leg of J1_LEGS) rowsForLeg(leg).forEach((row, i) => assert.equal(checks[leg][i].reason ?? checks[leg][i].result, P.sourcesOf(leg, row).includes(step) ? 'row-recorded-more-than-once' : 'PASS', `${step}: ${row}`));
        assert.ok(J1_LEGS.flatMap((leg) => j1({ [step]: ['PASS', 'FAIL'] })[leg]).some((r) => r.result === 'FAIL'), `${step}: a FAIL is still a FAIL`);
    }
    const run = await ingestion(t, '130');
    await run.j1(scored(J1, J1_LEGS));
    assert.deepEqual(J1_LEGS.map((await run.report()).parent), ['PASS', 'PASS']);
    await run.j1(scored(J1, J1_LEGS, { 'session PDF': ['PASS', 'PASS'] }));
    const r = await run.report();
    assert.deepEqual(J1_LEGS.map(r.parent), ['NOT_SET', 'PASS']);
    assert.equal(r.rows('J1.a').filter((x) => x === 'row-recorded-more-than-once').length, 1);
});

test('an ordinary row whose PASS its own file contradicts earns nothing, in the row list or in the leg', async (t) => {
    const run = await ingestion(t, '131'), id = rowsForLeg('J6')[2];
    const clean = ORDINARY('J6'), note = (verdict, truncated = 0) => ({ ...clean, diagnostics: { byOwner: { 'J6': { notPassing: verdict ? [{ id, verdict }] : [], truncated } }, unlisted: 0 } });
    const read = async (body) => { await run.ordinary('J6', body); return run.report(); };
    let r = await read(clean);
    assert.ok(r.parent('J6') === 'PASS' && r.rows('J6').every((x) => x === 'PASS'));
    for (const verdict of ['HOLD', 'EXTERNAL', 'HUMAN', 'NOT_RUN']) {
        r = await read(note(verdict));
        assert.deepEqual(r.rows('J6').map((x, i) => (i === 2 ? x : x === 'PASS')), rowsForLeg('J6').map((_, i) => (i === 2 ? 'row-results-conflict' : true)), verdict);
        assert.deepEqual([r.selected('J6')[2], r.parent('J6')], ['NOT_SET', 'NOT_SET'], verdict);
    }
    r = await read(note('FAIL'));
    assert.deepEqual([r.rows('J6')[2], r.selected('J6')[2], r.parent('J6')], ['check-failed', 'FAIL', 'FAIL']);
    // Results the report cannot read, or that name fewer rows than they count, cannot rule a contradiction out.
    for (const [body, reason] of [[{ ...note('HOLD'), diagnostics: { byOwner: { 'J6': { notPassing: [{ id, verdict: 'planted' }], truncated: 0 } }, unlisted: 0 } }, 'results-not-published'], [{ ...clean, diagnostics: null }, 'results-not-published'], [note(null, 3), 'reason-not-published']]) {
        r = await read(body);
        assert.deepEqual(new Set(r.rows('J6')), new Set([reason]));
        assert.ok(r.selected('J6').every((s) => s === 'NOT_SET') && r.parent('J6') === 'NOT_SET');
    }
});

test("J1.a passes on its own take's coaching; the rows that need the repeat's answer hold J1.b alone (PO 2026-12-27, nightly 52052101790)", () => {
    for (const step of ['coaching differs between takes', 'coaching prompt binding']) for (const verdict of ['HOLD', 'FAIL']) {
        const checks = j1({ [step]: [verdict] });
        assert.ok(checks['J1.a'].every((r) => r.result === 'PASS'), `J1.a, ${step} ${verdict}`);
        assert.ok(checks['J1.b'].some((r) => r.result !== 'PASS'), `J1.b, ${step} ${verdict}`);
    }
    // Review of #2325: the first take's saved inputs and generation are J1.a's own, judged apart from the repeat.
    for (const [verdict, result] of [['FAIL', 'FAIL'], ['HOLD', 'NOT_PROVEN'], [[], 'NOT_PROVEN']]) {
        const checks = j1({ 'first take coaching prompt binding': verdict, 'coaching prompt binding': 'HOLD' });
        assert.ok(checks['J1.a'].some((r) => r.result === result), `J1.a, first take ${verdict}`);
    }
    // J1.a's own coaching missing, shown differently from what was saved, or stating a detail the take does not hold is still its own.
    for (const step of ['coaching rendered', 'coaching visible = saved', 'coaching invents no name or number'])
        assert.ok(j1({ [step]: ['FAIL'] })['J1.a'].some((r) => r.result === 'FAIL'), step);
});
