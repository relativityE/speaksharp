"use strict";
// J8's durable records for its one account create (cleanup-evidence.cjs): one create per journey, an unanswered create keeps the
// next run out, and only a bound terminal result or a complete, later zero-residue lookup clears it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');
const { SOURCE_COUNTS } = require('../cleanup-plan.cjs');
const ev = require('../cleanup-evidence.cjs');

const T0 = Date.parse('2026-11-14T12:00:00Z');
const at = (ms) => new Date(T0 + ms).toISOString();
const REF = 'acct-unit-j8';
const attempt = (over = {}) => ({ attemptId: 'J8-1', leg: 'J8.a', lookupRef: REF, transportDeadlineMs: 1000, ...over });
const terminal = (over = {}) => ({ attemptId: 'J8-1', lookupRef: REF, outcome: 'created', accountRef: 'acct-server', receivedAt: at(3), beforeAbort: true, ...over });
const residue = (observedAt, over = {}) => ({ lookupRef: REF, observedAt, queries: [{ kind: 'account', scope: REF, count: 0 }],
    residueChecks: SOURCE_COUNTS.residueChecks, residueNonZero: 0, ...over });
const started = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-attempts-'));
    ev.beginRun(dir, 'run-1', ['J8'], at(0));
    return dir;
};
/** A run that sent its create and never got an answer; the run-level marker is already recorded, so only the attempt blocks. */
const unanswered = () => {
    const dir = started();
    ev.recordCreateAttempt(dir, 'run-1', attempt(), at(0));
    ev.recordRecovery(dir, 'run-1', 'unit-recovery', at(1));
    return dir;
};
const recover = (dir, proof, opts) => ev.recordAttemptRecovery(dir, 'run-1', 'J8-1', proof, opts);
const found = (over = {}) => ({ lookupRef: REF, lookup: 'one', accountRef: 'acct-server', observedAt: at(5), ...over });

describe('one account create per journey', () => {
    it('refuses a second create in the run, under any reference', () => {
        const dir = unanswered();
        for (const lookupRef of [REF, 'acct-other'])
            assert.throws(() => ev.recordCreateAttempt(dir, 'run-1', attempt({ attemptId: 'J8-2', leg: 'J8.b', lookupRef })), /already sent its one account create/);
    });
    it('refuses a create whose slot another worker claimed but has not sent yet', () => {
        const dir = unanswered();
        fs.rmSync(path.join(dir, 'run-1.attempt.J8-1.sent.json'));
        assert.throws(() => ev.recordCreateAttempt(dir, 'run-1', attempt({ attemptId: 'J8-2' })), /already claimed its one account create/);
    });
});

describe('an unanswered create keeps the next run out', () => {
    it('blocks admission even when the run itself is marked recovered', () => {
        const a = ev.admitRun(unanswered());
        assert.equal(a.admitted, false);
        assert.match(a.reason, /no terminal result/);
    });
    it('refuses an answer for another account, or one that arrived after the client aborted', () => {
        const dir = unanswered();
        const answer = (over) => () => ev.answerCreateAttempt(dir, 'run-1', 'J8-1', terminal(over));
        assert.throws(answer({ lookupRef: 'acct-other' }), /not bound to this attempt/);
        assert.throws(answer({ attemptId: 'J8-9' }), /not bound to this attempt/);
        assert.throws(answer({ beforeAbort: false }), /may still complete/);
    });
    it('checks the recorded answer again on read', () => {
        const dir = unanswered();
        fs.writeFileSync(path.join(dir, 'run-1.attempt.J8-1.answered.json'), JSON.stringify({ result: terminal({ outcome: 'refused', status: 422, beforeAbort: false }) }));
        const a = ev.admitRun(dir);
        assert.equal(a.admitted, false);
        assert.match(a.reason, /answer evidence not valid/);
    });
});

describe('recovering an unanswered create', () => {
    it('a created result needs a complete zero lookup taken after the answer', () => {
        const dir = unanswered();
        const tryIt = (r) => () => recover(dir, { kind: 'terminal', result: terminal(), residue: r });
        assert.throws(tryIt(undefined), /no residue lookup/);
        assert.throws(tryIt(residue(at(4), { residueChecks: SOURCE_COUNTS.residueChecks - 1 })), /incomplete/);
        assert.throws(tryIt(residue(at(4), { residueNonZero: 1 })), /incomplete/);
        assert.throws(tryIt(residue(new Date(Date.now() + 3600_000).toISOString())), /future time/);
        assert.throws(tryIt(residue(at(4), { queries: [{ kind: 'account', scope: REF, count: 1 }] })), /not a zero count/);
        assert.throws(tryIt(residue(at(2))), /before the create was answered/);
        assert.equal(ev.admitRun(dir).admitted, false);
        tryIt(residue(at(4)))();
        assert.equal(ev.admitRun(dir).admitted, true);
    });
    it('with no documented server deadline a lookup alone never clears it; with one, only a lookup after it does', () => {
        const dir = unanswered(), opts = { serverDeadline: { ms: 600_000, source: 'unit test' } };
        const proof = (ms) => ({ kind: 'after-server-deadline', residue: residue(at(ms)) });
        assert.throws(() => recover(dir, proof(86_400_000)), /no server-enforced deadline is documented/);
        assert.throws(() => recover(dir, proof(599_999), opts), /could still land/);
        recover(dir, proof(600_000), opts);
        assert.equal(ev.admitRun(dir, opts).admitted, true);
        assert.equal(ev.admitRun(dir).admitted, false);
    });
    it('a found account keeps admission closed until a complete zero lookup taken after it was found', () => {
        const dir = unanswered();
        const cleaned = (ms) => () => recover(dir, { kind: 'landed-and-cleaned', residue: residue(at(ms)) });
        assert.throws(cleaned(20), /no landed record/);
        assert.throws(() => ev.recordAttemptLanded(dir, 'run-1', 'J8-1', found({ lookup: 'zero' })), /not established/);
        ev.recordAttemptLanded(dir, 'run-1', 'J8-1', found(), at(10));
        const a = ev.admitRun(dir);
        assert.equal(a.admitted, false);
        assert.match(a.reason, /found under its reservation/);
        assert.throws(cleaned(9), /before the account was found/);
        cleaned(11)();
        assert.equal(ev.admitRun(dir).admitted, true);
    });
});

describe('cleanup evidence for what a run created', () => {
    const account = { kind: 'account', ref: 'acct-server' };
    const done = { ...account, action: 'delete', outcome: 'done' };
    const zero = (kind) => ({ kind, scope: REF, count: 0 });
    const write = (over, opts = {}) => ev.writeCleanupEvidence(started(), 'run-1',
        [{ journey: 'J8', reserveExhausted: false, steps: [done], left: [], created: [account], verification: { kind: 'zero-residue', queries: [zero('account')] }, ...over }],
        { cleanupExhausted: () => false, ...opts });
    const reasons = (over, opts) => (write(over, opts).incompleteReasons.J8 ?? []).join('; ');
    it('is complete when every created resource was cleaned and checked', () => assert.equal(write({}).cleanup, 'complete'));
    it('needs a finished cleanup step for that exact resource', () => assert.match(reasons({ steps: [{ ...done, ref: 'acct-other' }] }), /created account acct-server has no completed cleanup step/));
    it('refuses a nothing-created claim when something was created', () => assert.match(reasons({ steps: [], verification: { kind: 'nothing-created' } }), /recorded creating 1 resource/));
    it('needs a leftover check for every kind created', () => assert.match(reasons({ created: [account, { kind: 'session', ref: 's-1' }] }), /no residue query for session/));
    it('keeps a journey incomplete for a run fault or an unproven case', () => {
        assert.match(reasons({}, { runFaults: ['the runner crashed'] }), /the runner crashed/);
        assert.match(reasons({ unproven: ['case cleanup unproven'] }), /case cleanup unproven/);
    });
});
