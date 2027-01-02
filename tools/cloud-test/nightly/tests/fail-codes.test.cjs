"use strict";
// Run 51690450753: the kept dispositions named failing rows by id only. These tests pin the carried codes to their producers'
// own literals and prove a disposition names the predicate, never content.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { UNLISTED, DOWNLOAD_BAR_CODES, J1D_REASONS, observedFailCodes, publishedFailCodes } = require('../fail-codes.cjs');
const { rowDiagnostics, ORDINARY_ROW_ALLOWLIST } = require('../coaching-row-allowlist.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const root = path.join(__dirname, '..', '..', '..', '..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the download-bar codes are exactly what rwtDownloadBar.ts pushes, its holds and the witness faults', () => {
    const bar = src('tests/live/helpers/rwtDownloadBar.ts');
    const pushed = [...bar.matchAll(/(?:fail|hold)\.push\(([^;]*?)\)/g)].map((m) => m[1]);
    const literal = new Set();
    for (const p of pushed) {
        for (const m of p.matchAll(/'([a-z-]+)'/g)) literal.add(m[1]);
        for (const m of p.matchAll(/`\$\{family\}-([a-z-]+)`/g)) for (const f of ['speech', 'meaning']) literal.add(`${f}-${m[1]}`);
    }
    for (const m of /const holds = (.*);/.exec(bar)?.[1].matchAll(/'([a-z-]+)'/g) ?? []) literal.add(m[1]);
    // Beside an ahead bar: how far, which reading of barOf showed it, and what the network count said.
    const ahead = /function aheadCodes[\s\S]*?\n\}/.exec(bar)[0];
    const bands = /const band = (.*);/.exec(ahead)[1].match(/'[^']+'/g).map((b) => `ahead-${b.slice(1, -1)}`);
    const own = [...ahead.matchAll(/`\$\{family\}-([a-z-]+[a-z])`/g)].map((m) => m[1]);
    assert.deepEqual([bands.length, own.length], [3, 2]);
    for (const f of ['speech', 'meaning']) for (const c of [...bands, ...own, 'ahead-by-status']) literal.add(`${f}-${c}`);
    const readings = /function barOf[\s\S]*?\n\}/.exec(bar)[0];
    for (const m of readings.matchAll(/add\('([a-z-]+)'/g)) literal.add(`${m[1].startsWith('meaning') ? 'meaning' : 'speech'}-ahead-by-${m[1]}`);
    const faults = /export type WitnessFault = ([\s\S]*?);/.exec(src('tests/live/helpers/modelReuseWitness.ts'))[1];
    for (const m of faults.matchAll(/'([a-z-]+)'/g)) literal.add(m[1]);
    assert.deepEqual([...DOWNLOAD_BAR_CODES].sort(), [...literal].sort());
});

test('the J1.d reasons are exactly the Progress verdicts\' and the sign-out row\'s own codes', () => {
    const progress = src('tests/live/helpers/rwtProgressOverview.ts');
    const literal = new Set([...progress.matchAll(/\b(?:fail|hold)\('([a-z_]+)'/g)].map((m) => m[1]));
    const stops = [...progress.matchAll(/o\.stoppedAt = '([a-z_]+)'/g)].map((m) => m[1]);
    for (const s of stops) literal.add(`control_${s}`);
    assert.match(progress, /fail\(`\$\{name\}_picker_empty`/);
    for (const n of ['stat_cards', 'analysis_tools']) literal.add(`${n}_picker_empty`);
    const signOut = /reason: why \? ([\s\S]*?),\n/.exec(src('tests/live/helpers/rwtSignOutRecorder.ts'))[1];
    for (const m of signOut.matchAll(/'([a-z-]+)'/g)) literal.add(m[1]);
    assert.deepEqual([...J1D_REASONS].sort(), [...literal].sort());
});

test('observed codes: from the one matching receipt row, FAIL or HOLD only, unknown values become code-unlisted', () => {
    const bar = 'download bar shows only what has arrived, to 100%';
    const raw = [{ step: bar, verdict: 'FAIL', evidence: { codes: 'speech-ahead-of-bytes,meaning-not-cold,a free sentence' } }];
    assert.deepEqual(observedFailCodes({ step: bar, verdict: 'FAIL' }, raw, 'focus-points-session'),
        ['speech-ahead-of-bytes', 'meaning-not-cold', UNLISTED]);
    assert.equal(observedFailCodes({ step: bar, verdict: 'PASS' }, raw, 'focus-points-session'), null);
    assert.equal(observedFailCodes({ step: bar, verdict: 'FAIL' }, raw, 'one-instance-strict'), null, 'another suite');
    assert.equal(observedFailCodes({ step: bar, verdict: 'FAIL' }, [...raw, ...raw], 'focus-points-session'), null, 'two matching rows');
    const j1d = [{ step: 'J1.d:progress-header-counts-saved-takes', verdict: 'FAIL', evidence: { reason: 'header_count_missing' } }];
    assert.deepEqual(observedFailCodes({ step: j1d[0].step, verdict: 'FAIL' }, j1d, 'returning-signout-j1d'), ['header_count_missing']);
    assert.deepEqual(observedFailCodes({ step: j1d[0].step, verdict: 'FAIL' }, [{ ...j1d[0], evidence: {} }], 'returning-signout-j1d'), [UNLISTED]);
    assert.equal(observedFailCodes({ step: 'J1.d:history-preserved', verdict: 'FAIL' }, j1d, 'returning-signout-j1d'), null, 'an unlisted J1.d row');
});

test('the disposition publishes the codes beside the row id, only from its own vocabulary', () => {
    const J1 = DISPATCHES.find((d) => d.id === 'J1');
    const suites = [
        { suite: 'open-mic-first-session', assertions: [{ assertion: 'download bar shows only what has arrived, to 100%', verdict: 'FAIL',
            failCodes: ['speech-complete-before-bytes', 'speech-ahead-of-bytes'] }] },
    ];
    // G10 (Dec 25): J1.d is its own ordinary dispatch on its own account; its rows publish through the ordinary map.
    const J1d = DISPATCHES.find((x) => x.id === 'J1.d');
    const j1d = [{ suite: 'returning-signout-j1d', assertions: [{ assertion: 'J1.d:progress-header-counts-saved-takes', verdict: 'FAIL', failCodes: ['header_count_missing'] },
        { assertion: 'J1.d:progress-controls-open', verdict: 'FAIL', failCodes: ['speech-ahead-of-bytes'] }] }];
    const d = rowDiagnostics(suites, { dispatchSuites: J1.suites });
    const dd = rowDiagnostics(j1d, { allowlist: ORDINARY_ROW_ALLOWLIST, dispatchSuites: J1d.suites });
    const find = (leg, id) => (leg === 'J1.d' ? dd : d).byOwner[leg].notPassing.find((r) => r.id === id);
    assert.deepEqual(find('J1.a', 'download-bar-truthful'), { id: 'download-bar-truthful', verdict: 'FAIL', codes: ['speech-complete-before-bytes', 'speech-ahead-of-bytes'] });
    assert.deepEqual(find('J1.d', 'progress-header-counts-saved-takes').codes, ['header_count_missing']);
    assert.equal(find('J1.d', 'progress-controls-open').codes, undefined, 'a code from another row\'s vocabulary publishes nothing');
    assert.equal(publishedFailCodes('download-bar-truthful', Array(25).fill('speech-no-bar')), null, 'at most twenty-four');
    assert.equal(publishedFailCodes('history-preserved', ['overview_unread']), null, 'a row with no vocabulary');
});

test('the producers carry the J1.d reason into the receipt row: the code only, never the detail', () => {
    const journey = src('tests/live/helpers/rwtJ1dJourney.ts');
    assert.match(journey, /\.\.\.\(typeof v\.reason === 'string' \? \{ reason: v\.reason \} : \{\}\)/);
    assert.match(journey, /const reason = v\.evidence\?\.reason;/);
    // G10 (Dec 25): J1.d's producer is its own-account journey (helpers/rwtJ1OwnAccount.ts), no longer the J1 spec.
    const own = src('tests/live/helpers/rwtJ1OwnAccount.ts');
    assert.match(own, /j\.receipt\.row\(a\.id, a\.result, v\.detail, typeof v\.reason === 'string' && \/\^\[a-z\]\[a-z0-9_-\]\{0,63\}\$\/\.test\(v\.reason\) \? \{ reason: v\.reason \} : undefined\);/);
    // The download bar already writes its codes into the row (rowEvidence.codes).
    assert.match(src('tests/live/helpers/rwtDownloadBar.ts'), /rowEvidence: \{ codes: codes\.join\(','\), id: DOWNLOAD_BAR_ROW_ID/);
});

test('nightly 51804393186: J1.d\'s repeat page publishes why it failed or held, from its own verdict\'s reasons only', () => {
    const { REPEAT_REASONS } = require('../fail-codes.cjs');
    const repeat = src('tests/live/helpers/rwtRepeatOrigin.ts');
    const written = new Set([...repeat.matchAll(/status: '(?:FAIL|HOLD)', reason: '([a-z_]+)'/g)].map((m) => m[1]));
    assert.ok(written.size > 0);
    assert.deepEqual([...REPEAT_REASONS].sort(), [...written].sort());
    const id = 'repeat-page-shows-saved-target-no-clarity';
    const step = `J1.d:${id}`;
    const seen = (reason, suite = 'returning-signout-j1d') => observedFailCodes({ step, verdict: 'HOLD' }, [{ step, verdict: 'HOLD', evidence: { reason } }], suite);
    assert.deepEqual(seen('no_stored_comparison'), ['no_stored_comparison']);
    assert.deepEqual(seen('the coaching tip a person got'), [UNLISTED]);
    assert.deepEqual(seen('focus_not_default'), [UNLISTED], 'another row\'s reason');
    assert.equal(seen('no_stored_comparison', 'one-instance-strict'), null, 'another suite');
    const d = rowDiagnostics([{ suite: 'returning-signout-j1d', assertions: [{ assertion: step, verdict: 'HOLD', failCodes: ['no_stored_comparison'] }] }],
        { allowlist: ORDINARY_ROW_ALLOWLIST, dispatchSuites: DISPATCHES.find((x) => x.id === 'J1.d').suites });
    assert.deepEqual(d.byOwner['J1.d'].notPassing, [{ id, verdict: 'HOLD', codes: ['no_stored_comparison'] }]);
    assert.equal(publishedFailCodes(id, ['focus_not_default']), null);
});

test('J1.d\'s "What changed" row publishes why it failed or held, from its own verdict\'s reasons only', () => {
    const { REPEAT_CHANGE_REASONS } = require('../fail-codes.cjs');
    const helper = src('tests/live/helpers/rwtRepeatChange.ts');
    const written = new Set([...helper.matchAll(/(?:(?:hold|fail)\(|status: 'HOLD', reason: )'([a-z_]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...REPEAT_CHANGE_REASONS].sort(), [...written].sort());
    const step = 'J1.d:repeat-shows-what-changed';
    const seen = (reason, suite = 'returning-signout-j1d') => observedFailCodes({ step, verdict: 'FAIL' }, [{ step, verdict: 'FAIL', evidence: { reason } }], suite);
    assert.deepEqual(seen('score_wrong'), ['score_wrong']);
    assert.deepEqual(seen('Score: 51 to 73'), [UNLISTED]);
    assert.equal(seen('score_wrong', 'one-instance-strict'), null, 'another suite');
});

test('nightly 52581830652: the rows that named no cause publish exactly their producer\'s reasons', () => {
    const codes = require('../fail-codes.cjs');
    const union = (file, name) => new Set([...new RegExp(`export type ${name} = ([\\s\\S]*?);`).exec(src(file))[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...codes.SWITCH_REASONS].sort(), [...union('tests/live/helpers/rwtOracles.ts', 'SwitchIsolationReason')].sort());
    assert.deepEqual([...codes.REFUSAL_REASONS].sort(), [...union('tests/live/helpers/rwtOneInstance.ts', 'RefusalReason')].sort());
    for (const [suite, step, id, reason] of [['focus-points-session', 'take after switching products is clean', 'take-after-switching-products-is-clean', 'heard_point_not_detected'],
        ['one-instance-strict', 'another device is refused at the app boundary', 'other-device-refused', 'request_failed'],
        ['one-instance-strict', 'Try again while the first browser records is still refused', 'try-again-still-refused', 'admitted']]) {
        const seen = (r, s = suite) => observedFailCodes({ step, verdict: 'HOLD' }, [{ step, verdict: 'HOLD', evidence: { reason: r } }], s);
        assert.deepEqual(seen(reason), [reason]);
        assert.deepEqual(seen('a private sentence'), [UNLISTED]);
        assert.equal(seen(reason, 'returning-signout-j1d'), null, 'another suite');
        assert.deepEqual(publishedFailCodes(id, [reason], suite), [reason]);
    }
});

test('the switch, short-Stop and J3.b coaching vocabularies are exactly their producers\' literals', () => {
    const { REUSE_CODES, INTEGRITY_REASONS, VISIBLE_SAVED_CODES } = require('../fail-codes.cjs');
    const reuse = src('tests/live/helpers/modelReuseWitness.ts');
    const lit = new Set();
    for (const m of reuse.matchAll(/(?:fail|hold)\.push\(([^;]*?)\);/g)) {
        for (const x of m[1].matchAll(/'([a-z-]+)'/g)) lit.add(x[1]);
        for (const x of m[1].matchAll(/`\$\{family\}-([a-z-]+)`/g)) for (const f of ['speech', 'meaning']) lit.add(`${f}-${x[1]}`);
        for (const x of m[1].matchAll(/`\$\{product\}-([a-z-]+)`/g)) for (const p of ['open-mic', 'focus-points']) lit.add(`${p}-${x[1]}`);
    }
    const faults = /export type WitnessFault = ([\s\S]*?);/.exec(src('tests/live/helpers/modelReuseWitness.ts'))[1];
    for (const m of faults.matchAll(/'([a-z-]+)'/g)) lit.add(m[1]);
    assert.match(src('tests/live/helpers/rwtFocusPointsJourney.ts'), /codes: reuse\?\.codes\.join\(','\) \?\? 'not-listening'/);
    lit.add('not-listening');
    assert.deepEqual([...REUSE_CODES].sort(), [...lit].sort());
    const integrity = src('tests/live/helpers/rwtFocusCoachingIntegrity.ts');
    const reasons = new Set([...integrity.matchAll(/reason: '([a-z_]+)'/g)].map((m) => m[1]));
    for (const m of /function phraseFault\([^)]*\): ([^{]*)\{/.exec(integrity)[1].matchAll(/'([a-z_]+)'/g)) reasons.add(m[1]);
    assert.deepEqual([...INTEGRITY_REASONS].sort(), [...reasons].sort());
    const kinds = [.../export type ShownNext =([\s\S]*?);\n/.exec(src('tests/live/helpers/rwtShownNext.ts'))[1].matchAll(/kind: '([a-z_]+)'/g)].map((m) => m[1]);
    assert.match(src('tests/live/helpers/rwtJourney.ts'), /\{ shownNext: shownNext\.kind, wellFrom: liveWell === savedWell \? 'coach' : 'results' \}/);
    assert.deepEqual([...VISIBLE_SAVED_CODES].sort(), [...kinds.map((k) => `shownNext:${k}`), 'wellFrom:coach', 'wellFrom:results'].sort());
    const { SHORT_STOP_CODES, shortStopVerdict } = require('../oracles/payment-wall.cjs');
    const body = /function shortStopVerdict\(r\) \{[\s\S]*?\n\}\n/.exec(src('tools/cloud-test/nightly/oracles/payment-wall.cjs'))[0];
    const written = new Set([...body.matchAll(/(?:codes: \[|flag\(|hold\()'([a-z-]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...SHORT_STOP_CODES].sort(), [...written].sort());
    assert.equal(shortStopVerdict({ settled: false }).codes[0], 'page-not-settled');
});

test('the further rows publish their codes beside their ids; another row\'s or a free value never', () => {
    const J1 = DISPATCHES.find((d) => d.id === 'J1');
    const J3a = DISPATCHES.find((d) => d.id === 'J3.a');
    const raw = (step, verdict, evidence) => [{ step, verdict, evidence }];
    assert.deepEqual(observedFailCodes({ step: 'short-stop-no-save', verdict: 'FAIL' }, raw('short-stop-no-save', 'FAIL', { codes: 'mic-live-after-stop,PLANTED' }),
        'open-mic-first-session'), ['mic-live-after-stop', UNLISTED]);
    assert.deepEqual(observedFailCodes({ step: 'switching products downloads no model again', verdict: 'FAIL' },
        raw('switching products downloads no model again', 'FAIL', { codes: 'meaning-model-downloaded-again' }), 'focus-points-session'), ['meaning-model-downloaded-again']);
    assert.deepEqual(observedFailCodes({ step: 'Focus coaching length', verdict: 'FAIL' }, raw('Focus coaching length', 'FAIL', { reason: 'visible_truncated', wellWords: 12 }),
        'focus-points-partial'), ['visible_truncated']);
    assert.deepEqual(observedFailCodes({ step: 'Focus coaching visible = saved', verdict: 'FAIL' },
        raw('Focus coaching visible = saved', 'FAIL', { shownNext: 'conflict', wellFrom: 'results' }), 'focus-points-partial'), ['shownNext:conflict', 'wellFrom:results']);
    // G10 (Dec 25): in J1 the short Stop is AHT-01's take 5 (J1.a's row); J1.c's own leg publishes it from its own suite.
    const d1 = rowDiagnostics([{ suite: 'open-mic-first-session', assertions: [{ assertion: 'short-stop-no-save', verdict: 'FAIL', failCodes: ['mic-live-after-stop'] }] }],
        { dispatchSuites: J1.suites });
    assert.deepEqual(d1.byOwner['J1.a'].notPassing, [{ id: 'short-stop-no-save', verdict: 'FAIL', codes: ['mic-live-after-stop'] }]);
    assert.deepEqual(observedFailCodes({ step: 'short-stop-no-save', verdict: 'FAIL' }, raw('short-stop-no-save', 'FAIL', { codes: 'mic-live-after-stop' }),
        'short-stop-own-account-j1c'), ['mic-live-after-stop']);
    const J1c = DISPATCHES.find((d) => d.id === 'J1.c');
    const dc = rowDiagnostics([{ suite: 'short-stop-own-account-j1c', assertions: [{ assertion: 'short-stop-no-save', verdict: 'FAIL', failCodes: ['mic-live-after-stop'] }] }],
        { allowlist: ORDINARY_ROW_ALLOWLIST, dispatchSuites: J1c.suites });
    assert.deepEqual(dc.byOwner['J1.c'].notPassing, [{ id: 'short-stop-no-save', verdict: 'FAIL', codes: ['mic-live-after-stop'] }]);
    const d3 = rowDiagnostics([{ suite: 'focus-points-session', assertions: [
        { assertion: 'switching products downloads no model again', verdict: 'FAIL', failCodes: ['meaning-model-downloaded-again'] },
        { assertion: 'Focus coaching length', verdict: 'FAIL', failCodes: ['shownNext:conflict'] }] }], { dispatchSuites: J3a.suites });
    const rows = d3.byOwner['J3.a'].notPassing;
    assert.deepEqual(rows.find((r) => r.id === 'switching-downloads-no-model-again').codes, ['meaning-model-downloaded-again']);
    assert.equal(rows.find((r) => r.id === 'focus-coaching-length').codes, undefined, 'another row\'s vocabulary publishes nothing');
});

test('J1.d says why its last row failed on the public pages, and nothing outside that vocabulary', () => {
    const row = { step: 'J1.d:return-signed-out', verdict: 'FAIL' };
    const raw = (step, verdict, evidence) => [{ step, verdict, evidence }];
    for (const reason of ['public_help_missing', 'public_help_no_sign_in', 'share_address_wrong', 'public_example_missing', 'public_price_missing',
        'public_retired_plan_words', 'signup_sent_invalid', 'signup_email_not_explained', 'signup_password_not_explained']) {
        assert.deepEqual(observedFailCodes(row, raw('J1.d:return-signed-out', 'FAIL', { reason }), 'returning-signout-j1d'), [reason]);
    }
    assert.ok(!observedFailCodes(row, raw('J1.d:return-signed-out', 'FAIL', { reason: 'someone@example.com' }), 'returning-signout-j1d').includes('someone@example.com'));
});
