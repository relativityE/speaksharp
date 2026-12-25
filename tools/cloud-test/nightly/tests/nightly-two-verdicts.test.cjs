"use strict";
// Sam 12-17 (four-test subset): two verdicts, not a waiver. PRODUCT needs the scored assertions, verified cleanup and the
// required witnesses; TELEMETRY is reported beside it as verified | not-declared | unverified. A spec that declares no
// provider-readback stage reports `not-declared`, never a query that returned zero. Only a SUBSET plan may credit such a leg
// on its product verdict; J4.a still needs verified readback, and a full nightly keeps the strict verdict.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ordinaryReadback } = require('../ordinary-readback.cjs');
const { publishOrdinary } = require('../hosted-ordinary-cli.cjs');
const { collectHostedBrowserDispositions } = require('../collect-hosted-browser-dispositions.cjs');
const { buildHostedNightlyReport, renderHostedNightlySummary, NO_READBACK_STAGE_LEGS } = require('../hosted-nightly-report.cjs');
const { provenRows } = require('./planned-rows-fixture.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');

const sha = (c) => c.repeat(40);
const SOURCE = sha('c'), SERVED = sha('b');

test('readback: a receipt that binds nothing and misses nothing is not-declared; J4.a or a missing binding never is', async () => {
    const receipt = (readback, release = SERVED) => JSON.stringify({ release, suite: 'x', readback });
    const run = async (suite, readback, release) => {
        let asked = false;
        const settle = ordinaryReadback({ suites: [suite], inject: { readback: () => async () => { asked = true; return null; } } });
        const out = await settle({ identity: { servedSha: SERVED, dispatchId: 'J6' },
            files: new Map([[`${suite}.receipt.json`, receipt(readback, release)]]) });
        return { telemetry: out.telemetry, verified: out.telemetryVerified, asked };
    };
    assert.deepEqual(await run('one-instance-strict', { journeys: [], missingBindings: [] }),
        { telemetry: 'not-declared', verified: false, asked: false }, 'nothing declared: reported, nothing queried, nothing verified');
    assert.deepEqual(await run('one-instance-strict', { journeys: [] }), { telemetry: 'not-declared', verified: false, asked: false });
    for (const [suite, readback, release] of [
        ['save-retry-recovery-request-lost', { journeys: [], missingBindings: [] }],      // the run-bound J4.a suite
        ['one-instance-strict', { journeys: [], missingBindings: ['retry_save'] }],         // a declared stage that bound nothing
        ['one-instance-strict', { journeys: [], missingBindings: [] }, sha('9')],           // another release
        ['one-instance-strict', null],
        ['some-suite-configured-to-check', { journeys: [], missingBindings: [] }],         // not in the reviewed config
    ]) {
        const r = await run(suite, readback, release);
        assert.equal(r.telemetry, undefined, `${suite} ${JSON.stringify(readback)}`);
        assert.equal(r.verified, false);
    }
});

/** Scored suites for a dispatch whose reviewed product rows all PASS, with `edit(rows)` applied to the leg's suite. */
const { REQUIRED_PRODUCT_STEPS } = require('../coaching-row-allowlist.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const suitesFor = (dispatchId, edit = (rows) => rows) => Object.keys(DISPATCHES.find(d => d.id === dispatchId).suites).map(suite => ({
    suite, assertions: edit(REQUIRED_PRODUCT_STEPS.get(suite).map(step => ({ assertion: step, verdict: 'PASS' }))) }));
const witnesses = { takeWitness: { scope: 'evidence-only', witness: 'verified', reason: 'one_saved_take' },
    blockedWitness: { scope: 'evidence-only', witness: 'verified', reason: 'no_take_while_blocked' } };

test('publisher: the strict verdict is unchanged; product and telemetry are reported beside it', () => {
    const ran = (extra) => ({ admitted: true, executed: true, stop: null, identity: null, suites: suitesFor('J6'),
        legs: { J6: { outcome: 'PASS' } }, ...extra });
    const out = publishOrdinary(ran({ telemetryVerified: false, telemetry: 'not-declared' }), 'J6');
    assert.deepEqual([out.legs, out.product, out.telemetry], [{ J6: 'HOLD' }, { J6: 'PASS' }, 'not-declared']);
    const proven = publishOrdinary(ran({ telemetryVerified: true }), 'J6');
    assert.deepEqual([proven.legs, proven.product, proven.telemetry], [{ J6: 'PASS' }, { J6: 'PASS' }, 'verified']);
    const plain = publishOrdinary(ran({ telemetryVerified: false }), 'J6');
    assert.equal(plain.telemetry, 'unverified');
    // A claimed not-declared beside a verified readback is just verified; cleanup unproven means no product PASS.
    const dirty = publishOrdinary(ran({ stop: 'cleanup-unverified', telemetry: 'not-declared' }), 'J6');
    assert.deepEqual([dirty.legs, dirty.product], [{ J6: 'HOLD' }, { J6: 'HOLD' }]);
    const failed = publishOrdinary(ran({ legs: { J6: { outcome: 'FAIL' } }, telemetry: 'not-declared' }), 'J6');
    assert.deepEqual([failed.legs, failed.product], [{ J6: 'FAIL' }, { J6: 'FAIL' }]);
    // A witness-bound leg: product PASS also needs its witnesses (J7.b: the saved take AND the blocked-phase zero).
    const j7 = (extra) => publishOrdinary({ ...ran(), suites: suitesFor('J7.b'), legs: { 'J7.b': { outcome: 'PASS' } },
        telemetry: 'not-declared', ...extra }, 'J7.b').product;
    assert.deepEqual(j7(), { 'J7.b': 'HOLD' });
    assert.deepEqual(j7({ takeWitness: witnesses.takeWitness }), { 'J7.b': 'HOLD' });
    assert.deepEqual(j7(witnesses), { 'J7.b': 'PASS' });
});

test('subtest-first (Sam 12-17 19:47): J6 needs every strict-writer row; one missing refusal is HOLD, a FAIL dominates', () => {
    const ran = (suites, outcome = 'PASS') => ({ admitted: true, executed: true, stop: null, identity: null, suites,
        legs: { J6: { outcome } }, telemetry: 'not-declared' });
    const product = (suites, outcome) => publishOrdinary(ran(suites, outcome), 'J6').product.J6;
    assert.equal(product(suitesFor('J6')), 'PASS');
    // The strict writer's reviewed rows, not the older two-tab suite's.
    assert.ok(REQUIRED_PRODUCT_STEPS.get('one-instance-strict').includes('another device is refused at the app boundary'));
    assert.equal(REQUIRED_PRODUCT_STEPS.get('one-instance-strict').includes('take is recording before leaving'), false);
    const refusal = 'another device is refused at the app boundary';
    assert.equal(product(suitesFor('J6', rows => rows.filter(r => r.assertion !== refusal))), 'HOLD', 'one required refusal missing');
    assert.equal(product(suitesFor('J6', rows => rows.map(r => r.assertion === refusal ? { ...r, verdict: 'HOLD' } : r))), 'HOLD');
    assert.equal(product(suitesFor('J6', rows => [...rows, { assertion: refusal, verdict: 'HOLD' }])), 'HOLD', 'a duplicate non-PASS');
    assert.equal(product([]), 'HOLD');
    assert.equal(product([{ suite: 'abandon-and-two-tabs-take-over', assertions: [] }]), 'HOLD', 'the legacy two-tab suite is not J6');
    // An observed FAIL still dominates, whatever rows are missing.
    assert.equal(product(suitesFor('J6', rows => rows.slice(1)), 'FAIL'), 'FAIL');
    // J4.a: its own receipt contract, never J4.b's reopen rows.
    const j4a = REQUIRED_PRODUCT_STEPS.get('save-retry-recovery-request-lost');
    assert.ok(j4a.includes('J4.a: one take, nothing after Retry'));
    assert.equal(j4a.includes('review reopens the Retry Save take'), false);
    // End to end through the collector and the subset report: the missing refusal leaves the selected J6 NOT_SET.
    const out = publishOrdinary({ ...ran(suitesFor('J6', rows => rows.filter(r => r.assertion !== refusal))),
        identity: { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED, dispatchId: 'J6' } }, 'J6');
    const rows = collectHostedBrowserDispositions({ runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED,
        artifacts: new Map([['nightly-disposition-J6-901-1', Buffer.from(JSON.stringify(out))]]) }).rows;
    const j6 = rows.find(r => r.id === 'J6');
    assert.deepEqual([j6.outcome, j6.product, j6.telemetry], ['HOLD', 'HOLD', 'not-declared']);
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
        input: { runId: '901', attempt: 1, request: { mode: 'custom', ids: ['J6'] }, authorized: ['J6'] } });
    const binding = { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
    const sel = buildHostedNightlyReport({ binding, plan: r.plan, receipts: [{ binding, id: 'J6', scope: 'deployed-product', executed: true,
        outcome: j6.outcome, cleanupVerified: true, reason: j6.reason, product: j6.product, telemetry: j6.telemetry, rows: j6.rows }] }).selection;
    // Sam 20:02: the exact missing row is NOT_SET, every evaluated row is its own PASS, and the parent is NOT_SET.
    assert.deepEqual(sel.subtests['J6::other-device-refused'], { status: 'NOT_SET', reason: 'row-not-evaluated', launched: true });
    assert.deepEqual(Object.entries(sel.subtests).filter(([, x]) => x.status === 'PASS').length, Object.keys(sel.subtests).length - 1);
    assert.deepEqual([sel.verdict, sel.parents.J6, sel.product.J6],
        ['NOT_SET', { status: 'NOT_SET', reason: 'row-not-evaluated', launched: true }, 'NOT_SET']);
});

const identity = { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
const disposition = (id, edit) => Buffer.from(JSON.stringify({ admitted: true, executed: true, qualification: 'nightly-only',
    identity: { ...identity, dispatchId: id }, cleanup: 'verified', reason: 'independent-telemetry-readback-not-proven',
    legs: { [id]: 'HOLD' }, product: { [id]: 'PASS' }, telemetry: 'not-declared', ...edit }));
const collect = (id, edit) => collectHostedBrowserDispositions({ ...identity,
    artifacts: new Map([[`nightly-disposition-${id}-901-1`, disposition(id, edit)]]) }).rows.find(r => r.id === id);

test('collector: carries product and telemetry without changing the strict outcome', () => {
    assert.deepEqual(['outcome', 'product', 'telemetry'].map(k => collect('J6')[k]), ['HOLD', 'PASS', 'not-declared']);
    assert.equal(collect('J6', { cleanup: 'unverified' }).product, 'HOLD', 'product PASS needs verified cleanup');
    assert.equal(collect('J6', { telemetry: 'made-up' }).telemetry, 'unverified');
    assert.equal(collect('J6', { telemetry: 'verified' }).telemetry, 'unverified', 'verified only with the strict proven PASS');
    assert.equal(collect('J7.b').product, 'HOLD', 'J7.b product PASS needs both witnesses');
    assert.equal(collect('J6', { product: { J6: 'FAIL' } }).product, 'FAIL');
});

test('subset report: J6/J7.b/J7.c pass on product with telemetry not-declared; J4.a needs readback; full needs the whole contract', () => {
    assert.deepEqual([...NO_READBACK_STAGE_LEGS], ['J1.c', 'J1.d', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
    const { NO_READBACK_STAGE_SUITES } = require('../no-readback-stage.cjs');
    assert.equal(NO_READBACK_STAGE_SUITES.includes('save-retry-recovery-request-lost'), false, 'J4.a is never configured as no-stage');
    assert.equal(NO_READBACK_STAGE_SUITES.includes('one-instance-strict'), true);
    const planFor = (request, authorized) => {
        const r = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
            input: { runId: '901', attempt: 1, ...(request ? { request, authorized } : {}) } });
        assert.equal(r.state, 'PLANNED', r.reason);
        return r.plan;
    };
    const four = ['J4.a', 'J6', 'J7.b', 'J7.c'];
    const subset = planFor({ mode: 'custom', ids: four }, four);
    const { receiptRowsForLeg } = require('../receipt-subtests.cjs');
    const allPass = (id) => receiptRowsForLeg(id) ? { rows: Object.fromEntries(receiptRowsForLeg(id).map(r => [r, 'PASS'])) } : {};
    const row = (id, extra) => ({ binding: identity, id, scope: 'deployed-product', executed: true, outcome: 'HOLD', cleanupVerified: true,
        reason: 'independent-telemetry-readback-not-proven', product: 'PASS', telemetry: 'not-declared', ...allPass(id), ...provenRows(id), ...extra });
    const good = [row('J4.a', { outcome: 'PASS', telemetry: 'verified', reason: 'scored-settled-receipts' }), row('J6'), row('J7.b'), row('J7.c')];
    const v = (receipts, plan = subset) => buildHostedNightlyReport({ binding: identity, receipts, plan }).selection;
    const ok = v(good);
    assert.equal(ok.verdict, 'PASS');
    assert.equal(ok.qualification, 'subset-only');
    assert.equal(ok.fullPass, false);
    assert.deepEqual(ok.telemetry, { 'J4.a': 'verified', J6: 'not-declared', 'J7.b': 'not-declared', 'J7.c': 'not-declared' });
    const summary = renderHostedNightlySummary(buildHostedNightlyReport({ binding: identity, receipts: good, plan: subset }));
    assert.match(summary, /\| J6 \| PASS \| every-required-subtest-passed \| yes \| PASS \| not applicable \|/);
    assert.match(summary, /Subset run: not full-nightly or release evidence\./);
    // J4.a cannot use the not-declared path: without its own verified readback it is HOLD.
    assert.equal(v([row('J4.a'), row('J6'), row('J7.b'), row('J7.c')]).verdict, 'NOT_SET');
    const noReadback = v([row('J4.a'), row('J6'), row('J7.b'), row('J7.c')]);
    assert.deepEqual(noReadback.parents['J4.a'], { status: 'NOT_SET', reason: 'telemetry-unverified', launched: true });
    // The product result stays visible when the combined result is inconclusive.
    assert.equal(noReadback.product['J4.a'], 'PASS');
    assert.match(renderHostedNightlySummary(buildHostedNightlyReport({ binding: identity, receipts: [row('J4.a'), row('J6'), row('J7.b'),
        row('J7.c')], plan: subset })), /\| J4\.a \| NOT_SET \| telemetry-unverified \| yes \| PASS \| not proven \|/);
    // A no-stage leg with telemetry not proven (not "not declared"), no product PASS, or unverified cleanup is HOLD.
    for (const edit of [{ telemetry: 'unverified' }, { product: 'HOLD' }, { cleanupVerified: false }, { product: undefined }]) {
        const r = v([good[0], row('J6', edit), good[2], good[3]]);
        assert.equal(r.parents.J6.status, 'NOT_SET', JSON.stringify(edit));
        // PO 12-25 / review: an executed leg whose cleanup is unproven makes the whole run INVALID, never PASS.
        assert.equal(r.verdict, edit.cleanupVerified === false ? 'INVALID' : 'NOT_SET');
    }
    // An observed product FAIL is FAIL even though the strict verdict was HOLD.
    assert.equal(v([good[0], row('J6', { product: 'FAIL' }), good[2], good[3]]).verdict, 'FAIL');
    // PO 12-19, a full plan: exactly the eight contract legs pass on their whole product evidence, with telemetry not applicable.
    // The same receipts give J4.a, J1.a and every other leg nothing, so the run is not green.
    const { NO_READBACK_CONTRACT, meetsNoReadbackContract } = require('../no-readback-stage.cjs');
    assert.deepEqual(Object.keys(NO_READBACK_CONTRACT).sort(), [...NO_READBACK_STAGE_LEGS]);
    for (const [id, rows] of Object.entries(NO_READBACK_CONTRACT))
        assert.deepEqual(rows, [...receiptRowsForLeg(id)].sort(), `${id}: the contract names every reviewed row`);
    const full = planFor();
    const fullReceipts = full.legs.map(id => row(id));
    const fullReport = buildHostedNightlyReport({ binding: identity, receipts: fullReceipts, plan: full });
    const strict = fullReport.selection;
    assert.equal(strict.qualification, 'nightly-full');
    assert.deepEqual(Object.keys(strict.parents).filter(id => strict.parents[id].status === 'PASS').sort(), [...NO_READBACK_STAGE_LEGS]);
    assert.equal(strict.telemetry.J6, 'not-declared', 'never verified');
    // These receipts claim the served app for the four Stripe test-mode legs too, so those carry no usable receipt and the run
    // is INVALID for them (PO 12-25: a leg that did not execute is never a quiet NOT RUN).
    assert.deepEqual([strict.verdict, strict.fullPass], ['INVALID', false]);
    assert.deepEqual(strict.invalid.map(x => [x.leg, x.reason]).sort(), ['J1.f', 'J2', 'J7.d', 'J9.a'].map(id => [id, 'no-execution-receipt']));
    const j6Row = fullReport.journeys.find(j => j.journey === 'J6').subtests[0];
    assert.deepEqual([j6Row.outcome, j6Row.reason], ['PASS', 'product-proven-telemetry-not-applicable']);
    assert.match(renderHostedNightlySummary(fullReport), /\| J6 \| PASS \| evaluated-pass \| yes \| PASS \| not applicable \|/);
    // Any one gap keeps each leg out: a missing or extra row, a HOLD product, a readback that did not qualify, unproven
    // cleanup, another hold reason or no product verdict. An observed FAIL stays FAIL, and a required row's observed FAIL is the
    // leg's FAIL even though its strict verdict was held. A duplicate claim earns nothing.
    const fullLeg = (id, edit) => v(full.legs.map(x => row(x, x === id ? edit : {})), full).parents[id].status;
    for (const id of NO_READBACK_STAGE_LEGS) {
        const rows = allPass(id).rows; const [first, ...rest] = Object.keys(rows);
        assert.equal(fullLeg(id, { rows: { ...rows, [first]: 'FAIL' } }), 'FAIL', `${id}: a required row that failed`);
        for (const edit of [{ rows: Object.fromEntries(rest.map(r => [r, 'PASS'])) }, { rows: undefined },
            { rows: { ...rows, 'not-a-reviewed-row': 'PASS' } }, { product: 'HOLD' }, { product: undefined }, { telemetry: 'unverified' },
            { telemetry: undefined }, { cleanupVerified: false }, { reason: 'saved-take-witness-not-verified' }])
            assert.equal(fullLeg(id, edit), 'NOT_SET', `${id} ${JSON.stringify(edit)}`);
        // The contract refuses these by itself, without relying on the report's own later checks.
        assert.equal(meetsNoReadbackContract(row(id)), true);
        for (const edit of [{ cleanupVerified: false }, { executed: false }, { scope: 'stripe-test-mode-sandbox' }, { id: 'J4.a' }])
            assert.equal(meetsNoReadbackContract(row(id, edit)), false, `${id} ${JSON.stringify(edit)}`);
        assert.equal(fullLeg(id, { outcome: 'FAIL' }), 'FAIL');
        assert.equal(fullLeg(id, { product: 'FAIL' }), 'FAIL');
        assert.equal(v([...fullReceipts, row(id)], full).parents[id].status, 'NOT_SET', `${id}: duplicate`);
    }
    // No plan, a plan that does not verify, or a validly digested full plan of another run, SHA pair or catalog: the strict
    // verdict stands in the journey table too.
    const { createHash } = require('node:crypto');
    const { verifyPlan } = require('../test-selection.cjs');
    const canonical = (x) => Array.isArray(x) ? `[${x.map(canonical).join(',')}]` : x && typeof x === 'object'
        ? `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}` : JSON.stringify(x);
    const foreign = (edit) => {
        const { digest, ...body } = { ...full, ...edit };
        const plan = { ...body, digest: createHash('sha256').update(canonical(body)).digest('hex') };
        assert.equal(digest, full.digest);
        assert.equal(verifyPlan(plan), true, 'the foreign plan itself verifies');
        return plan;
    };
    for (const plan of [undefined, { ...full, digest: 'f'.repeat(64) }, foreign({ run: { ...full.run, runId: '902' } }),
        foreign({ run: { ...full.run, servedSha: sha('9') } }), foreign({ run: { ...full.run, sourceSha: sha('9') } }),
        foreign({ run: { ...full.run, attempt: 2 } }), foreign({ catalogDigest: 'f'.repeat(64) })]) {
        const report = buildHostedNightlyReport({ binding: identity, receipts: fullReceipts, plan });
        const j6 = report.journeys.find(j => j.journey === 'J6');
        assert.deepEqual([j6.outcome, j6.plannedOutcome, report.selection.verdict], ['HOLD', 'HOLD', 'NOT_SET']);
    }
    // Full qualification is unchanged: strict leg PASSes make it green even though catalog-row legs have no evaluated rows.
    const sandbox = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']); // the report's Stripe test-mode legs
    const strictPass = v(full.legs.map(id => row(id, { outcome: 'PASS', telemetry: 'verified',
        ...(sandbox.has(id) ? { scope: 'stripe-test-mode-sandbox' } : {}) })), full);
    assert.deepEqual([strictPass.verdict, strictPass.parents.J6.status, strictPass.parents['J1.a'].status], ['PASS', 'PASS', 'PASS']);
    assert.equal(strictPass.subtests['J3.a::AHT-02:saved-once'].status, 'NOT_SET', 'never painted from the leg');
    assert.equal(strictPass.subtests['J1.a::AHT-01:saved-once'].status, 'PASS', 'its own planned row (planned-checks.cjs)');
    const bareLeg = v(full.legs.map(id => row(id, { outcome: 'PASS', telemetry: 'verified', ...(id === 'J1.a' ? { plannedRows: undefined } : {}) })), full);
    assert.deepEqual([bareLeg.parents['J1.a'].status, bareLeg.subtests['J1.a::AHT-01:saved-once'].status], ['NOT_SET', 'NOT_SET'], 'a leg PASS with no row results');
    // PO 2026-12-22 (evidence only): a contract leg that misses names its gap, and J4.a names its readback refusal. Stripping
    // the three evidence keys leaves the report exactly as it was built without them: no outcome, reason or count moves.
    const EVIDENCE_KEYS = ['contractGap', 'telemetryRefusal', 'telemetryReadbackCause', 'telemetryReadbackCodes'];
    const strip = (report) => JSON.parse(JSON.stringify(report, (k, val) => (EVIDENCE_KEYS.includes(k) ? undefined : val)));
    const leg = (report, id) => report.journeys.flatMap(j => j.subtests).find(l => l.id === id);
    const { ['scenario-execution']: _held, ...tenRows } = allPass('J6').rows;
    const gapReceipts = full.legs.map(id => id === 'J6' ? row(id, { rows: tenRows })
        : id === 'J4.a' ? row(id, { telemetry: 'unverified', telemetryRefusal: 'readback-not-qualified', telemetryReadbackCause: 'readback-events-missing',
            telemetryReadbackCodes: ['family:model_attribution_receipt'] })
            : row(id));
    const labelled = buildHostedNightlyReport({ binding: identity, receipts: gapReceipts, plan: full });
    assert.deepEqual(leg(labelled, 'J6').contractGap, { absent: ['scenario-execution'], failing: [], extra: [], unknownExtra: 0, conditions: [] });
    assert.deepEqual([leg(labelled, 'J4.a').telemetryRefusal, leg(labelled, 'J4.a').telemetryReadbackCause], ['readback-not-qualified', 'readback-events-missing']);
    assert.deepEqual(leg(labelled, 'J4.a').telemetryReadbackCodes, ['family:model_attribution_receipt']);
    const bare = buildHostedNightlyReport({ binding: identity, receipts: gapReceipts.map(r => {
        const { telemetryRefusal: _r, telemetryReadbackCause: _c, telemetryReadbackCodes: _k, ...rest } = r; return rest; }), plan: full });
    assert.deepEqual(strip(labelled), strip(bare));
    assert.deepEqual([leg(labelled, 'J6').outcome, leg(labelled, 'J4.a').outcome, labelled.selection.verdict], ['HOLD', 'HOLD', 'INVALID']);
    // A leg that meets its contract, a PASS leg, an unlisted label, or a subset plan publishes none.
    assert.equal('contractGap' in leg(fullReport, 'J6'), false);
    const junk = buildHostedNightlyReport({ binding: identity, receipts: full.legs.map(id => id === 'J4.a'
        ? row(id, { telemetry: 'unverified', telemetryRefusal: 'free text 123' }) : row(id)), plan: full });
    assert.equal('telemetryRefusal' in leg(junk, 'J4.a'), false);
    const passed = buildHostedNightlyReport({ binding: identity, receipts: full.legs.map(id => id === 'J4.a'
        ? row(id, { outcome: 'PASS', telemetry: 'verified', reason: 'scored-settled-receipts', telemetryRefusal: 'readback-not-qualified' }) : row(id)), plan: full });
    assert.equal('telemetryRefusal' in leg(passed, 'J4.a'), false);
    const subsetGap = buildHostedNightlyReport({ binding: identity, receipts: [row('J4.a'), row('J6', { rows: tenRows }), row('J7.b'), row('J7.c')], plan: subset });
    assert.equal('contractGap' in leg(subsetGap, 'J6'), false);
});

test('J7.b review-reopen booleans (Sam 12-17 19:52): exactly five booleans, J7.b only, evidence only', () => {
    const { reopenEvidence } = require('../hosted-ordinary-entry.cjs');
    const five = { listed: true, detailShown: true, reloadShown: false, reopenedMatchesSaved: true, reloadedMatchesSaved: false };
    const suite = 'adverse-mic-model-download-fails';
    const files = (rows, release = SERVED, name = suite) => new Map([[`${name}.receipt.json`,
        JSON.stringify({ suite: name, release, rows })]]);
    const row = (evidence) => ({ step: 'the recovered take reopens from Analytics', verdict: 'PASS', detail: 'x', evidence });
    // Only the five booleans leave the receipt: no digest, id or text even when the row carries more.
    assert.deepEqual(reopenEvidence('J7.b', files([row({ ...five, savedDigest: 'secret', savedId: 'id' })]), SERVED), five);
    for (const [why, id, f] of [
        ['two rows', 'J7.b', files([row(five), row(five)])],
        ['a non-boolean', 'J7.b', files([row({ ...five, listed: 'yes' })])],
        ['a missing field', 'J7.b', files([row({ listed: true })])],
        ['another release', 'J7.b', files([row(five)], sha('9'))],
        ['another leg', 'J7.c', files([row(five)], SERVED, 'adverse-mic-model-offline-mid-download')],
    ]) assert.equal(reopenEvidence(id, f, SERVED), null, why);
    // Published for J7.b only, re-reduced; never changes a verdict.
    const ran = { admitted: true, executed: true, stop: null, identity: null, suites: suitesFor('J7.b'), legs: { 'J7.b': { outcome: 'PASS' } },
        telemetry: 'not-declared', ...witnesses };
    const out = publishOrdinary({ ...ran, reopen: { ...five, savedDigest: 'secret' } }, 'J7.b');
    assert.deepEqual(out.reopen, five);
    const { reopen, ...rest } = out;
    assert.deepEqual(rest, publishOrdinary(ran, 'J7.b'), 'evidence only: everything else identical');
    assert.equal(publishOrdinary({ ...ran, legs: { J6: { outcome: 'PASS' } }, reopen: five }, 'J6').reopen, undefined);
    assert.doesNotMatch(JSON.stringify(out), /secret/);
    // Collector and report carry exactly the five booleans, shown on the summary; extra keys drop the field.
    assert.deepEqual(collect('J7.b', { reopen: five, ...witnesses }).reopen, five);
    assert.equal(collect('J7.b', { reopen: { ...five, extra: true }, ...witnesses }).reopen, undefined);
    assert.equal(collect('J6', { reopen: five }).reopen, undefined);
    const plan = selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
        input: { runId: '901', attempt: 1, request: { mode: 'custom', ids: ['J7.b'] }, authorized: ['J7.b'] } }).plan;
    const receipt = { binding: identity, id: 'J7.b', scope: 'deployed-product', executed: true, outcome: 'HOLD', cleanupVerified: true,
        reason: 'independent-telemetry-readback-not-proven', product: 'PASS', telemetry: 'not-declared' };
    const withE = buildHostedNightlyReport({ binding: identity, plan, receipts: [{ ...receipt, reopen: five }] });
    const without = buildHostedNightlyReport({ binding: identity, plan, receipts: [receipt] });
    assert.deepEqual(withE.selection.evidence, { 'J7.b': { reopen: five } });
    assert.deepEqual(withE.selection.parents, without.selection.parents);
    assert.match(renderHostedNightlySummary(withE), /J7\.b review reopen: listed yes, detailShown yes, reloadShown no, reopenedMatchesSaved yes, reloadedMatchesSaved no/);
    assert.equal(buildHostedNightlyReport({ binding: identity, plan, receipts: [{ ...receipt, reopen: { listed: 1 } }] }).selection.parents['J7.b'].reason,
        'no-receipt', 'a malformed field invalidates the row');
});

test('evaluated rows (Sam 12-17 20:02): the publisher reduces each reviewed row to PASS/FAIL by id, bound to its own leg', () => {
    const { evaluatedRows } = require('../hosted-ordinary-cli.cjs');
    const { REQUIRED_PRODUCT_IDS, REQUIRED_PRODUCT_STEPS } = require('../coaching-row-allowlist.cjs');
    const steps = REQUIRED_PRODUCT_STEPS.get('one-instance-strict');
    const ids = REQUIRED_PRODUCT_IDS.get('one-instance-strict');
    const suite = (assertions) => [{ suite: 'one-instance-strict', assertions }];
    const rowsOf = (assertions, d = 'J6') => evaluatedRows(suite(assertions), d);
    // Evaluated PASS, FAIL and missing: PASS / FAIL / absent.
    const out = rowsOf([{ assertion: steps[0], verdict: 'PASS' }, { assertion: steps[1], verdict: 'FAIL' }]);
    assert.deepEqual(out, { J6: { [ids[0]]: 'PASS', [ids[1]]: 'FAIL' } });
    // A FAIL anywhere among duplicates is FAIL; a HOLD or a mixed PASS/HOLD is absent.
    assert.deepEqual(rowsOf([{ assertion: steps[0], verdict: 'PASS' }, { assertion: steps[0], verdict: 'FAIL' }]), { J6: { [ids[0]]: 'FAIL' } });
    assert.deepEqual(rowsOf([{ assertion: steps[0], verdict: 'PASS' }, { assertion: steps[0], verdict: 'HOLD' }]), {});
    assert.deepEqual(rowsOf([{ assertion: steps[0], verdict: 'HOLD' }]), {});
    // Unreviewed steps, another dispatch's suite, two copies of the suite, or no dispatch give nothing.
    assert.deepEqual(rowsOf([{ assertion: 'a step nobody reviewed', verdict: 'FAIL' }]), {});
    assert.deepEqual(rowsOf([{ assertion: steps[0], verdict: 'PASS' }], 'J4.a'), {});
    assert.deepEqual(evaluatedRows([...suite([{ assertion: steps[0], verdict: 'PASS' }]), ...suite([])], 'J6'), {});
    assert.deepEqual(evaluatedRows(suite([{ assertion: steps[0], verdict: 'PASS' }]), undefined), {});
    // The collector keeps only this leg's reviewed ids with PASS/FAIL; anything else drops the whole map.
    assert.deepEqual(collect('J6', { rows: { J6: { [ids[0]]: 'PASS' } } }).rows, { [ids[0]]: 'PASS' });
    for (const bad of [{ J6: { 'not-a-j6-row': 'PASS' } }, { J6: { [ids[0]]: 'HOLD' } }, { 'J7.b': { [ids[0]]: 'PASS' } }])
        assert.deepEqual(collect('J6', { rows: bad }).rows, {}, JSON.stringify(bad));
});
