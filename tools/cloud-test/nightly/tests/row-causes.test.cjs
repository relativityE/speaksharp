"use strict";
// Nightly 51804393186: the closed causes of the three rows that failed or held without one (row-causes.cjs), and nothing else.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const C = require('../row-causes.cjs');
const { CODE_IDS, UNLISTED, observedFailCodes, publishedFailCodes } = require('../fail-codes.cjs');
const { HOLD_CODE_SUITES, observedHoldCodes } = require('../hold-codes.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { ROW_ALLOWLIST, ORDINARY_ROW_ALLOWLIST, rowDiagnostics } = require('../coaching-row-allowlist.cjs');

const REPO = path.resolve(__dirname, '../../../..');
const src = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const J1 = 'open-mic-first-session', J3B = 'focus-points-partial';
const SAVES = 'probe saves isolated', NONE = 'no repeat comparison is shown or stored without a target', HELPS = 'Focus coaching helps cover the chosen points';
const suitesOf = (id) => DISPATCHES.find((d) => d.id === id).suites;
const seen = (suite, step, verdict, evidence, detail = 'a sentence') => observedFailCodes({ step, verdict }, [{ step, verdict, detail, evidence }], suite);
/** What one dispatch's uploaded file would carry for one row. */
const uploaded = (dispatch, suite, step, verdict, failCodes) => rowDiagnostics([{ suite, assertions: [{ assertion: step, verdict, failCodes }] }], { dispatchSuites: suitesOf(dispatch) });

test('the three rows of run 51804393186 publish their cause and their own bounded fields', () => {
    const counts = { designedTakes: 5, takes: 5, leases: 5, missingBindings: 1, ambiguousBindings: 0, straySaves: 0, capturedTakes: 2, completedSessions: 3 };
    const saves = seen(J1, SAVES, 'FAIL', counts, "a take's recording saved no completed session");
    assert.deepEqual(saves, ['take-saved-nothing', 'designedTakes:5', 'takes:5', 'leases:5', 'missingBindings:1', 'ambiguousBindings:0', 'straySaves:0', 'capturedTakes:2', 'completedSessions:3']);
    assert.deepEqual(uploaded('J1', J1, SAVES, 'FAIL', saves).byOwner['J1.a'].notPassing, [{ id: 'probe-saves-isolated', verdict: 'FAIL', codes: saves }]);
    const none = seen(J3B, NONE, 'HOLD', { linkage: 'unlinked', boundToRepeat: 0, onSource: 0, panelState: 'not_settled', attemptLines: 0, reason: 'panel_not_settled' });
    assert.deepEqual(none, ['panel_not_settled', 'linkage:unlinked', 'panel:not_settled', 'boundToRepeat:0', 'onSource:0', 'attemptLines:0']);
    assert.deepEqual(uploaded('J3.b', J3B, NONE, 'HOLD', none).byOwner['J3.b'].notPassing, [{ id: 'no-comparison-without-a-target', verdict: 'HOLD', codes: none }]);
    assert.deepEqual(seen(J3B, NONE, 'HOLD', undefined, 'the no-comparison observation failed (TimeoutError)'), ['observation-failed']);
    assert.deepEqual(seen(J3B, NONE, 'HOLD', { linkage: 'unverified', boundToRepeat: null, onSource: null, panelState: 'not_read', attemptLines: null, reason: 'press_not_unlinked' }),
        ['press_not_unlinked', 'linkage:unverified', 'panel:not_read'], 'an unread count is not published as a number');
    const helps = seen(J3B, HELPS, 'HOLD', { rubricVersion: 'x', reason: 'meaning_scorer_timeout' });
    assert.deepEqual(helps, ['meaning_scorer_timeout']);
    assert.deepEqual(uploaded('J3.b', J3B, HELPS, 'HOLD', helps).byOwner['J3.b'].notPassing, [{ id: 'focus-coaching-helps-cover-the-chosen-points', verdict: 'HOLD', codes: helps }]);
    // Judged in parts: each part that did not pass, never one that did, and none of the scores, phrases or versions beside them.
    assert.deepEqual(seen(J3B, HELPS, 'FAIL', { rubricVersion: 'x', bestPhrase: 'well', scores: 'planted words:0.2', bestScore: 0.41, openPointVerdict: 'HOLD', omissionVerdict: 'PASS',
        groundingWell: 'FAIL', groundingWellReason: 'contradicted_by_transcript', groundingNext: 'PASS', groundingNextReason: 'grounded' }),
    ['open-point:HOLD', 'well:FAIL', 'well-grounding:contradicted_by_transcript']);
    // How many words were unsupported is a number beside that one reason only, never the words.
    const held = { groundingWell: 'HOLD', groundingWellReason: 'unsupported_detail' };
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { ...held, unsupportedDetailWords: 1 }), ['well:HOLD', 'well-grounding:unsupported_detail', 'unsupportedDetailWords:1']);
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { ...held, unsupportedDetailWords: 'ordinal' }), ['well:HOLD', 'well-grounding:unsupported_detail', 'unsupportedDetailWords:invalid']);
    // A thin link says how many spoken words it had, a number only; no other reason carries it.
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { groundingWell: 'HOLD', groundingWellReason: 'thin_link_to_speech', spokenWordsWell: 2, unsupportedDetailWords: 1 }), ['well:HOLD', 'well-grounding:thin_link_to_speech', 'spokenWordsWell:2']);
    assert.deepEqual(seen(J3B, HELPS, 'FAIL', { groundingWell: 'FAIL', groundingWellReason: 'not_about_this_speech', spokenWordsWell: 0 }), ['well:FAIL', 'well-grounding:not_about_this_speech']);
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { openPointVerdict: 'HOLD', groundingWell: 'PASS', groundingWellReason: 'grounded', unsupportedDetailWords: 0 }), ['open-point:HOLD']);
    assert.deepEqual(seen(J3B, HELPS, 'FAIL', undefined, 'no coaching answer'), ['no-coaching-answer']);
});

test('nightly 51863138126: J5.c\'s next take and J3.b\'s saved target publish their cause and their own closed states', () => {
    const J5C = 'abandon-and-two-tabs-close-tab', NEXT = 'next take saves only itself', SAME = 'Practice again keeps the saved target';
    const next = seen(J5C, NEXT, 'FAIL', { bindingA: 'observed', bindingB: 'observed', successorCreated: true, successorReleased: true, duplicateObserved: false, rowsBefore: 1 }, 'bound session row missing');
    assert.deepEqual(next, ['bound-session-row-missing', 'left-take:observed', 'next-take:observed', 'next-take-created-before-read:yes', 'next-take-released:yes', 'duplicate-observed:no']);
    const j5c = rowDiagnostics([{ suite: J5C, assertions: [{ assertion: NEXT, verdict: 'FAIL', failCodes: next }] }], { allowlist: ORDINARY_ROW_ALLOWLIST, dispatchSuites: suitesOf('J5.c') });
    assert.deepEqual(j5c.byOwner['J5.c'].notPassing, [{ id: 'next-take-saves-only-itself', verdict: 'FAIL', codes: next }]);
    const same = seen(J3B, SAME, 'FAIL', { reads: 40, shown: 'ready', savedAction: true, targetMatches: false, resultsKept: null, reason: 'saved-target-mismatch' });
    assert.deepEqual(same, ['saved-target-mismatch', 'shown:ready', 'saved-point:yes', 'target-matches:no']);
    assert.deepEqual(uploaded('J3.b', J3B, SAME, 'FAIL', same).byOwner['J3.b'].notPassing, [{ id: 'practice-again-keeps-the-saved-target', verdict: 'FAIL', codes: same }]);
    // Nothing planted is copied: a near-miss sentence, a word, an id, or a value where a yes/no belongs.
    for (const detail of ['bound session row missing for a@b.example', 'Bound session row missing', 'toString', '', null, 7]) assert.deepEqual(seen(J5C, NEXT, 'FAIL', {}, detail), [UNLISTED]);
    assert.deepEqual(seen(J5C, NEXT, 'HOLD', { bindingA: 'planted', successorCreated: '5551234567' }, 'row owner mismatch'), ['row-owner-mismatch', UNLISTED]);
    assert.deepEqual(seen(J3B, SAME, 'FAIL', { reason: 'my mother', shown: 'umbrella', savedAction: 1 }), [UNLISTED]);
    // The same row name in the save-retry suite was not reviewed for these causes.
    assert.equal(publishedFailCodes('next-take-saves-only-itself', next, 'save-retry-recovery'), null);
});

test('a value outside its row\'s own list is never copied: numbers under reason, words, other rows\' causes and near-miss sentences', () => {
    // `reason` holding a phone number, a decimal, a transcript word, an id, an address, a source literal of another file, and non-text.
    for (const reason of ['5551234567', '42', '3.14', 'umbrella', 'my mother', '5f0c5a3e-1111-4222-8333-444455556666', 'a@b.example', 'focus-points-session', 'no_stored_comparison', 'no-comparison-correct', '', 'PASS']) {
        assert.deepEqual(seen(J3B, NONE, 'HOLD', { reason }), [UNLISTED], reason);
        assert.deepEqual(seen(J3B, HELPS, 'HOLD', { reason }), [UNLISTED], reason);
    }
    for (const reason of [42, null, true, ['panel_not_settled'], { x: 1 }]) {
        assert.deepEqual(seen(J3B, NONE, 'HOLD', { reason }), [UNLISTED]);
        assert.deepEqual(seen(J3B, HELPS, 'HOLD', { reason }), [UNLISTED]);
    }
    assert.deepEqual(seen(J3B, NONE, 'HOLD', { reason: 'meaning_scorer_timeout' }), [UNLISTED], 'the other row\'s cause');
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { reason: 'panel_not_settled' }), [UNLISTED], 'the other row\'s cause');
    assert.deepEqual(seen(J3B, HELPS, 'HOLD', { openPointVerdict: 'planted', groundingWell: 'HOLD', groundingWellReason: '5551234567' }), [UNLISTED, 'well:HOLD']);
    assert.deepEqual(seen(J3B, NONE, 'HOLD', { reason: 'attempt_stored', linkage: '5551234567', panelState: 'planted' }), ['attempt_stored', UNLISTED]);
    // The saves row has no reason field: only its whole sentence is a cause.
    for (const detail of ['a take saved more than one session (a double save) by a@b.example', 'A take saved more than one session (a double save)', 'constructor', '', null, 7])
        assert.deepEqual(seen(J1, SAVES, 'FAIL', { reason: '5551234567', note: 'planted' }, detail), [UNLISTED], String(detail));
    // Counts are whole numbers from 0 to 8, or 9+; nothing else is a number here.
    const counted = (takes) => seen(J1, SAVES, 'FAIL', { takes }, 'a no-save recording probe observed a save')[1];
    assert.deepEqual([0, 8, 9, 5551234567, -1, 1.5, '3', NaN, null, [3]].map(counted), ['takes:0', 'takes:8', 'takes:9+', 'takes:9+', ...Array(6).fill('takes:invalid')]);
});

test('only the row\'s own suite, step and single matching receipt row can publish a cause', () => {
    const good = { reason: 'panel_not_settled' };
    // Both Focus suites record this row, so both name its cause; no other suite does.
    assert.deepEqual(seen('focus-points-session', NONE, 'HOLD', good), ['panel_not_settled']);
    for (const suite of [J1, 'short-stop-own-account-j1c', 'one-instance-strict', 'toString']) assert.equal(seen(suite, NONE, 'HOLD', good), null, suite);
    for (const suite of [J3B, 'focus-points-session', 'short-stop-own-account-j1c']) assert.equal(seen(suite, SAVES, 'FAIL', { takes: 1 }), null, suite);
    const row = { step: NONE, verdict: 'HOLD', evidence: good };
    assert.equal(observedFailCodes({ step: NONE, verdict: 'HOLD' }, [row, { ...row }], J3B), null, 'written twice');
    assert.equal(observedFailCodes({ step: NONE, verdict: 'FAIL' }, [row], J3B), null, 'another verdict');
    assert.equal(observedFailCodes({ step: NONE, verdict: 'PASS' }, [{ ...row, verdict: 'PASS' }], J3B), null, 'a PASS names nothing');
    assert.equal(observedFailCodes({ step: NONE, verdict: 'HOLD' }, undefined, J3B), null, 'no receipt');
    for (const evidence of [null, 'panel_not_settled', ['panel_not_settled'], 7]) assert.deepEqual(seen(J3B, NONE, 'HOLD', evidence), [UNLISTED], 'malformed evidence');
});

test('publication re-checks the row, its suite, its dispatch and every code; an id is never taken from upstream', () => {
    const ok = ['panel_not_settled', 'attemptLines:0'];
    assert.deepEqual(publishedFailCodes('no-comparison-without-a-target', ok, J3B), ok);
    assert.deepEqual(publishedFailCodes('no-comparison-without-a-target', ok, 'focus-points-session'), ok);
    for (const [codes, suite] of [[ok, undefined], [ok, 'short-stop-own-account-j1c'], [ok, J1], [['5551234567'], J3B], [['panel_not_settled', 'umbrella'], J3B], [['attemptLines:10'], J3B],
        [['attemptLines:5551234567'], J3B], [[], J3B], ['panel_not_settled', J3B], [Array(13).fill('panel_not_settled'), J3B], [[['panel_not_settled']], J3B]])
        assert.equal(publishedFailCodes('no-comparison-without-a-target', codes, suite), null, JSON.stringify([codes, suite]));
    // The same id in another suite has its own unreviewed row: nothing is published for it.
    const saved = ['take-saved-nothing', 'takes:5'];
    assert.deepEqual(publishedFailCodes('probe-saves-isolated', saved, J1), saved);
    for (const suite of ['focus-points-session', J3B]) {
        const id = suite === J3B ? 'J3.b' : 'J3.a';
        assert.equal(uploaded(id, suite, SAVES, 'FAIL', saved).byOwner[id].notPassing[0].codes, undefined, suite);
    }
    const j1c = rowDiagnostics([{ suite: 'short-stop-own-account-j1c', assertions: [{ assertion: SAVES, verdict: 'FAIL', failCodes: saved }] }],
        { allowlist: ORDINARY_ROW_ALLOWLIST, dispatchSuites: suitesOf('J1.c') });
    assert.equal(j1c.byOwner['J1.c'].notPassing[0].codes, undefined, 'J1.c');
    // Another dispatch's row, and an arbitrary slug as a row name, reach the file only as a count or not at all.
    assert.deepEqual(uploaded('J1', J3B, NONE, 'HOLD', ok), { byOwner: {}, unlisted: 0 });
    const planted = uploaded('J3.b', J3B, 'my-mother-5551234567', 'HOLD', ok);
    assert.deepEqual(planted, { byOwner: {}, unlisted: 1 });
});

test('every list is exactly what its producer writes, so a new or renamed cause fails here until it is reviewed', () => {
    const parity = src('tests/live/helpers/rwtHarnessParity.ts');
    const fn = parity.slice(parity.indexOf('export async function probeSaveIsolationRow'), parity.indexOf('same-target-numeric (catalog'));
    const plain = (s) => s.replace(/\\'/g, "'");
    const sentences = [...fn.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => plain(m[1])).filter((s) => / /.test(s) && !/^(?:probe saves isolated|every save take persisted)/.test(s));
    const j1 = src('tests/live/rwt-open-mic-first-session.live.spec.ts');
    const own = [...j1.matchAll(/row\('probe saves isolated', 'HOLD', '((?:[^'\\]|\\.)*)'\)/g)].map((m) => plain(m[1]));
    assert.equal(own.length, 2);
    assert.deepEqual(Object.keys(C.ISOLATION_CAUSES).sort(), [...new Set([...sentences, ...own])].sort());
    assert.equal(new Set(Object.values(C.ISOLATION_CAUSES)).size, Object.keys(C.ISOLATION_CAUSES).length, 'one code per sentence');
    for (const f of C.ISOLATION_COUNTS) assert.match(fn, new RegExp(`\\b${f}\\b`), f);

    const wording = src('tests/live/helpers/repeatMetricWording.ts');
    const shortAt = wording.indexOf('export const SHORT_TAKE_ROW');
    const none = wording.slice(wording.indexOf('export function noComparisonPrerequisite'), shortAt), short = wording.slice(shortAt);
    const reasons = [...none.matchAll(/reason: '([a-z_]+)'/g), ...none.matchAll(/out\('(?:HOLD|FAIL)', '[^']*', '([a-z_]+)'\)/g)].map((m) => m[1]);
    assert.deepEqual([...C.NO_COMPARISON_REASONS].sort(), [...new Set(reasons)].sort());
    assert.deepEqual([...C.SHORT_TAKE_REASONS].sort(), [...short.matchAll(/out\('(?:HOLD|FAIL)', '(?:[^'\\]|\\.)*', '([a-z_]+)'\)/g)].map((m) => m[1]).sort());
    assert.deepEqual(seen('focus-points-session', 'a take too short to compare stores no comparison', 'FAIL', { reason: 'short_take_comparison_shown', evaluation: 'observed', tooShort: true, targets: 0, attempts: 0, panelState: 'eligible', attemptLines: 1 }),
        ['short_take_comparison_shown', 'evaluation:observed', 'panel:eligible', 'targets:0', 'attempts:0', 'attemptLines:1']);
    assert.deepEqual([...C.LINKAGES].sort(), [...new Set([.../export type Linkage =([\s\S]*?);\n/.exec(wording)[1].matchAll(/kind: '([a-z]+)'/g)].map((m) => m[1]))].sort());
    const states = [.../function panelReadingState\([^)]*\): ([^{]*)\{/.exec(wording)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...C.PANELS].sort(), [...states, 'not_read'].sort());
    assert.match(src('tests/live/helpers/rwtFocusPointsJourney.ts'), /`the no-comparison observation failed \(\$\{name\}\)`/);

    const target = src('tests/live/helpers/rwtFocusSameTarget.ts');
    const why = [...target.matchAll(/out\('(?:FAIL|HOLD)', '(?:[^'\\]|\\.)*', '([a-z-]+)'\)/g)].map((m) => m[1]);
    assert.deepEqual([...C.SAME_TARGET_REASONS].sort(), [...new Set([...why, 'no-source'])].sort());
    assert.match(src('tests/live/helpers/rwtFocusPointsJourney.ts'), /FOCUS_SAME_TARGET_ROW, 'HOLD', '[^']*', \{ reason: 'no-source' \}/);
    assert.deepEqual([...C.SHOWN_TARGETS].sort(), [...[.../kind: ('ready'[^;]*);/.exec(target)[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]), 'not-observed'].sort());

    const capture = src('tests/live/helpers/rwtRecoveryCapture.ts'), fence = src('tests/live/helpers/rwtRecoveryFence1593.ts');
    const fenceRow = capture.slice(capture.indexOf('export function recoveryFenceRow'));
    const binding = capture.slice(capture.indexOf('private readBinding'), capture.indexOf('/** Every identity observed'));
    assert.match(fenceRow, /detail: `a take's creation contradicted itself \(\$\{bound\.reason\}\)`/);
    assert.deepEqual(Object.keys(C.FENCE_CAUSES).sort(), [...new Set([
        ...[...fenceRow.matchAll(/status: '(?:FAIL|HOLD)', detail: '((?:[^'\\]|\\.)*)'/g), ...fence.matchAll(/stop\('(?:FAIL|HOLD)', '((?:[^'\\]|\\.)*)'\)/g)].map((m) => plain(m[1])),
        ...[...binding.matchAll(/state: 'contradiction', reason: '([a-z_]+)'/g)].map((m) => `a take's creation contradicted itself (${m[1]})`),
    ])].sort());
    assert.equal(new Set(Object.values(C.FENCE_CAUSES)).size, Object.keys(C.FENCE_CAUSES).length, 'one code per sentence');

    const judge = src('tests/live/helpers/rwtCoachingJudge.ts'), journey = src('tests/live/helpers/rwtFocusPointsJourney.ts');
    const helpsPart = judge.slice(judge.indexOf('export function judgeQuestions'), judge.indexOf('export async function focusCoachingJudgeRows') + 4000);
    const holds = [...helpsPart.matchAll(/hold: (?:signal\?\.aborted \? '([a-z_]+)' : )?'([a-z_]+)'/g)].flatMap((m) => [m[1], m[2]]).filter(Boolean);
    const called = [...journey.matchAll(/hold: '(judge_[a-z_]+)'/g)].map((m) => m[1]);
    assert.match(judge, /hold: `meaning_model_\$\{loaded\.type === 'error' \? 'error' : loaded\.type\}`/);
    assert.match(judge, /scorerHold \?\? 'scores_unavailable'/);
    assert.deepEqual([...C.JUDGE_HOLDS].sort(), [...new Set([...holds, ...called, 'scores_unavailable', 'meaning_model_error', 'meaning_model_timeout'])].sort());
    const grounding = [.../function phraseGrounding\(([\s\S]*?)\n\}/.exec(judge)[1].matchAll(/verdict: '(?:FAIL|HOLD)', reason: '([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual([...C.GROUNDING].sort(), [...new Set(grounding)].sort());
});

test('one publisher per row: no cause here is also a hold code, and each id is the reviewed map\'s own', () => {
    for (const { suites, step, id, vocabulary } of C.ROW_CAUSES) for (const suite of suites) {
        assert.equal((ROW_ALLOWLIST.get(suite) ?? ORDINARY_ROW_ALLOWLIST.get(suite)).get(step).id, id);
        assert.equal(CODE_IDS.get(id), vocabulary);
        // An ordinary suite has no hold codes of its own; the coaching suites do, and never for this row.
        assert.equal(HOLD_CODE_SUITES.has(suite), ROW_ALLOWLIST.has(suite), suite);
        assert.equal(observedHoldCodes({ step, verdict: 'HOLD' }, [{ step, verdict: 'HOLD', detail: '', evidence: {} }], suite), null, step);
        for (const c of vocabulary) assert.match(c, /^[A-Za-z][A-Za-z_-]*(?::(?:[A-Za-z_-]+|\d|9\+))?$/, c);
    }
});
