"use strict";
// Real-product J1–J9 nightly regression, offline: serial order, both J4 paths, J8 held only in the rehearsal, failures
// reported and passed, and a hard stop on release drift, unexpected writes and missing cleanup. No network, no dispatch.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { describe, it } = require('node:test');
const { expect } = require('./expect-lite.cjs');
const { ALL_LEGS } = require('../journey-plan.cjs');
const J8 = require('../j8-live-adapters.cjs');
const { J8_SUITE } = require('../j8-receipt-mapping.cjs');
const seq = require('../regression-sequence.cjs');
const run = require('../regression-run.cjs');

const SHA = 'd4e50f40bae176fa3083d9068cd8e362625a060f';
const OTHER = '3184cd75aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const GRANT = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b'; // a v4 UUID, the live grant contract
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const byId = (id) => seq.DISPATCHES.find((d) => d.id === id);
const { requiredRows, withSettlement } = require('./settled-files.cjs');
const READBACK_SUITES = new Set(['open-mic-first-session', 'focus-points-session', 'focus-points-partial', J8_SUITE]);
const OWN_CONTRACT = new Set(['short-stop-own-account-j1c', 'returning-signout-j1d']);

/** A content-free receipt as rwtJourney.ts writes it: report-only HOLD, product rows, cleanup row, readback block. */
function receipt(suite, { release = SHA, rows = [], cleanup = 'PASS', testStatus = 'passed', omitCleanup = false } = {}) {
    const all = [{ step: 'base_q4 primary', verdict: 'HOLD', detail: 'report-only' }, { step: 'product step', verdict: 'PASS', detail: 'ok' }, ...rows];
    if (!omitCleanup) all.push({ step: 'run-owned cleanup', verdict: cleanup, detail: cleanup === 'PASS' ? 'deleted, zero residue' : 'residue unproven' });
    return {
        suite, release, meta: {}, rows: all, nonGating: [{ step: 'base_q4 primary', verdict: 'HOLD' }],
        readback: { journeys: READBACK_SUITES.has(suite) ? [{ journeyId: 'j-1', stages: ['session_during'] }] : [], missingBindings: [] }, testStatus,
    };
}
/** A dispatch's artifact files: one passing receipt per planned suite, plus readback verdicts where declared. */
function artifact(d, edit = {}, { settled = true } = {}) {
    const files = new Map();
    for (const suite of Object.keys(d.suites)) {
        // G10: J1.c and J1.d get no settlement (the finalizer does not know them), so their passing receipt carries its whole contract.
        const own = OWN_CONTRACT.has(suite) ? { rows: requiredRows(suite, ['run-owned cleanup']) } : {};
        const r = edit[suite] === undefined ? receipt(suite, own) : edit[suite];
        if (r === null) continue;
        files.set(`${suite}.receipt.json`, typeof r === 'string' ? r : JSON.stringify(r));
        if (READBACK_SUITES.has(suite)) files.set(`${suite}.readback-verdicts.json`, JSON.stringify({ suite, release: SHA, journeys: [{ journeyId: 'j-1', verdict: 'QUALIFIED' }], missingBindings: [] }));
    }
    return settled ? withSettlement(files) : files;
}
/** A fake executor: records calls, enforces that no two dispatches overlap, and serves per-dispatch artifacts. */
function executor({ files = {}, preflight = () => ({ served: SHA, main: SHA }) } = {}) {
    const ex = { calls: [], argv: [], active: 0, overlap: false, preflights: 0 };
    ex.preflight = async () => { ex.preflights += 1; return preflight(ex.calls.length); };
    ex.run = async (d, argv) => {
        ex.active += 1;
        if (ex.active > 1) ex.overlap = true;
        ex.calls.push(d.id);
        ex.argv.push(argv);
        await new Promise((r) => setTimeout(r, 1));
        ex.active -= 1;
        const f = files[d.id];
        return { runUrl: `https://github.com/example/actions/runs/${ex.calls.length}`, artifact: 'rwt-receipts-attempt-1', files: typeof f === 'function' ? f(d) : f ?? artifact(d) };
    };
    return ex;
}
const legOutcome = (res, leg) => res.verdicts.get(leg)?.outcome;

describe('plan', () => {
    it('covers each of the 24 legs exactly once, in journey order J1 → J9', () => {
        for (const mode of ['rehearsal', 'full']) {
            const plan = seq.buildPlan({ mode, claudeGrant: GRANT });
            const legs = plan.steps.flatMap((s) => s.legs);
            expect(legs.length).toBe(24);
            expect([...new Set(legs)].sort()).toEqual(ALL_LEGS.map((l) => l.id).sort());
            const journeys = plan.steps.map((s) => Number(s.journey.slice(1)));
            expect(journeys).toEqual([...journeys].sort((a, b) => a - b));
        }
    });
    it('rehearsal dispatches J1, J3, J4, J5, J6, J7 in order, holds J8 and continues to J9', () => {
        const plan = seq.buildPlan({ mode: 'rehearsal', claudeGrant: GRANT });
        expect(plan.steps.filter((s) => s.kind === 'dispatch').map((s) => s.id)).toEqual(['J1', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
        const j8 = plan.steps.find((s) => s.id === 'J8');
        expect(j8.kind).toBe('held');
        expect(j8.reason).toContain('PO hold');
        expect(plan.steps.slice(plan.steps.indexOf(j8) + 1).map((s) => s.id)).toEqual(['J9.a', 'J9.b']);
    });
    it('full mode dispatches J8 through its parent runner, and only full mode does', () => {
        const plan = seq.buildPlan({ mode: 'full', claudeGrant: GRANT });
        expect(plan.steps.find((s) => s.id === 'J8').kind).toBe('dispatch');
        expect(seq.dispatchArgv(byId('J8'), { expectedSha: SHA })).toContain(`rwt_j8_runner=${seq.J8_PARENT_RUNNER}`);
    });
    it('names every gap leg NOT RUN with its reason; J2 never opens live Checkout; J9.a is a candidate exception only', () => {
        const plan = seq.buildPlan({ claudeGrant: GRANT });
        const gaps = Object.fromEntries(plan.steps.filter((s) => s.kind === 'gap').map((s) => [s.id, s.reason]));
        expect(Object.keys(gaps)).toEqual(['J1.f', 'J2', 'J7.d', 'J9.a', 'J9.b']);
        expect(gaps.J2).toContain('Checkout');
        expect(gaps['J9.a']).toContain('not a production-paid result');
    });
    it('J1.e is HOLD until a hosted adapter witnesses both landed fixes, never NOT RUN or PASS', () => {
        for (const mode of ['rehearsal', 'full']) {
            const step = seq.buildPlan({ mode, claudeGrant: GRANT }).steps.find((s) => s.id === 'J1.e');
            expect(step.kind).toBe('blocked');
            expect(step.legs).toEqual(['J1.e']);
            expect(step.reason).toContain('#1900 and #2119 landed in source');
            expect(step.reason).toContain('no hosted adapter');
            expect(step.reason).toContain('next sign-in');
        }
    });
    it('without a PO-approved Claude grant, J1 and J3.b are BLOCKED (never sent to Gemini) and their argv is refused', () => {
        const plan = seq.buildPlan({ mode: 'rehearsal' });
        expect(plan.steps.filter((s) => s.kind === 'blocked' && s.reason.includes('Claude grant')).map((s) => s.id)).toEqual(['J1', 'J3.b']);
        expect(plan.steps.filter((s) => s.kind === 'blocked').map((s) => s.id)).toEqual(['J1', 'J1.e', 'J3.b']);
        expect(() => seq.dispatchArgv(byId('J1'), { expectedSha: SHA })).toThrow();
        expect(() => seq.buildPlan({ claudeGrant: 'bad grant;rm' })).toThrow();
    });
});

// Codex P1 on b7b9a43b: J4, J5.a, J5.bc and J6 (and J7, through rwtAdverseJourney) refuse to sign up their run-owned account
// unless RWT_CANARY_CLAIM_ACK carries the exact acknowledgement, which rc-gates takes straight from the dispatch input. Without
// it each halts at preflight ("HOLD before Production writes") and never exercises its journey. Derived from the spec source,
// so a spec that adds the gate later cannot be dispatched without the acknowledgement.
describe('canary-claim acknowledgement follows each spec\'s own gate', () => {
    const GATE = /process\.env\.RWT_CANARY_CLAIM_ACK\s*!==\s*RWT_CANARY_CLAIM_ACK_VALUE|\bprepareRunOwnedAccount\(|J8_CANARY_ACK/;
    const gatedBy = (spec) => {
        const src = fs.readFileSync(path.join(REPO, spec), 'utf8');
        if (GATE.test(src)) return spec;
        for (const m of src.matchAll(/from '\.\/helpers\/([A-Za-z0-9]+)'/g)) {
            const helper = `tests/live/helpers/${m[1]}.ts`;
            if (fs.existsSync(path.join(REPO, helper)) && GATE.test(fs.readFileSync(path.join(REPO, helper), 'utf8'))) return helper;
        }
        return null;
    };
    it('every dispatch whose spec gates its account on the acknowledgement passes it', () => {
        const gated = seq.DISPATCHES.filter((d) => gatedBy(d.spec)).map((d) => d.id);
        expect(gated).toEqual(['J1.c', 'J1.d', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c', 'J8']);
        for (const d of seq.DISPATCHES.filter((x) => gatedBy(x.spec))) {
            expect(seq.dispatchArgv(d, { expectedSha: SHA, claudeGrant: GRANT })).toContain(`rwt_canary_claim_ack=${seq.CANARY_ACK}`);
        }
    });
});

// Codex P2 on 7a8b86bb: the live spec takes the grant through claudeGrantId() (rwtJourney.ts), which accepts only a lowercase
// v4 UUID and turns anything else into null: no Claude pin, so J1.b / J3.b would run on ordinary provider selection (Gemini),
// which the PO forbids (11-29). The runner refuses any other grant id before a plan or a dispatch is built.
describe('the Claude grant id follows the live UUID contract', () => {
    const J1 = byId('J1');
    for (const bad of ['grant-cli-1', '6F1C2B3A-4D5E-4F60-8A7B-9C0D1E2F3A4B', '6f1c2b3a-4d5e-1f60-8a7b-9c0d1e2f3a4b',
        '6f1c2b3a-4d5e-4f60-ca7b-9c0d1e2f3a4b', ` ${GRANT}`, `${GRANT}\n`, `${GRANT}0`]) {
        it(`refuses ${JSON.stringify(bad)} for the plan and for the J1 dispatch`, () => {
            expect(() => seq.buildPlan({ claudeGrant: bad })).toThrow();
            expect(() => seq.dispatchArgv(J1, { expectedSha: SHA, claudeGrant: bad })).toThrow();
        });
    }
    it('accepts a lowercase v4 UUID and carries it unchanged', () => {
        expect(seq.dispatchArgv(J1, { expectedSha: SHA, claudeGrant: GRANT })).toContain(`rwt_claude_grant=${GRANT}`);
    });
    it('drift guard: the runner\'s pattern is the exact one claudeGrantId() uses', () => {
        const src = fs.readFileSync(path.join(REPO, 'tests/live/helpers/rwtJourney.ts'), 'utf8');
        const m = /export function claudeGrantId[\s\S]*?return \/(.+?)\/\.test\(value\)/.exec(src);
        expect(m && m[1]).toBe(seq.CLAUDE_GRANT_ID.source);
        expect(seq.CLAUDE_GRANT_ID.flags).toBe('');
    });
});

describe('dispatch arguments', () => {
    it('pins the exact release, the ref, the acknowledgements and the consent mode', () => {
        const a = seq.dispatchArgv(byId('J1'), { expectedSha: SHA, claudeGrant: GRANT });
        expect(a.slice(0, 5)).toEqual(['workflow', 'run', 'rc-gates.yml', '--ref', 'main']);
        for (const kv of [`diagnostic_release_sha=${SHA}`, 'gate=gate-3-dast', `rwt_writes_ack=${seq.WRITES_ACK}`, 'rwt_practice_consent=save_on_coaching_on',
            `rwt_canary_claim_ack=${seq.CANARY_ACK}`, `rwt_j1d_leg=${seq.J1D_ON_J1A}`, `rwt_claude_grant=${GRANT}`]) expect(a).toContain(kv);
        const j4 = seq.dispatchArgv(byId('J4.a'), { expectedSha: SHA });
        expect(j4).toContain('rwt_practice_consent=save_on');
        expect(j4).toContain(`rwt_canary_claim_ack=${seq.CANARY_ACK}`);
        expect(j4.some((x) => x.startsWith('rwt_claude_grant='))).toBe(false);
        expect(seq.dispatchArgv(byId('J7.a'), { expectedSha: SHA })).toContain('rwt_practice_consent=save_on');
        expect(() => seq.dispatchArgv(byId('J4.a'), { expectedSha: 'main' })).toThrow();
    });
    it('each grep selects exactly its own tests and none of its siblings in the same spec', () => {
        const title = (d, t) => [...d.describe, t].join(' ');
        for (const d of seq.DISPATCHES) {
            const re = new RegExp(seq.grepFor(d));
            for (const t of d.tests) expect(re.test(`chromium ${title(d, t)}`)).toBe(true);
            for (const o of seq.DISPATCHES.filter((x) => x !== d)) for (const t of o.tests) expect(re.test(title(o, t))).toBe(false);
        }
        expect(seq.grepFor(byId('J8'))).toBe(J8.SPEC_GREP);
    });
    it('every spec file, describe title and test title exists verbatim in tests/live (no drift)', () => {
        for (const d of seq.DISPATCHES) {
            const src = fs.readFileSync(path.join(REPO, d.spec), 'utf8');
            for (const t of [...d.describe, ...d.tests]) expect(src.includes(`'${t}'`) || src.includes(`\`${t}\``) || src.includes(t)).toBe(true);
        }
    });
});

describe('serial run', () => {
    it('REHEARSAL: one dispatch at a time in order, J8 NOT RUN (PO hold), J9 NOT RUN, nine report rows', async () => {
        const ex = executor();
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.overlap).toBe(false);
        expect(ex.calls).toEqual(['J1', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
        expect(ex.preflights).toBe(15); // one per dispatch, plus the recheck after the last one
        expect(res.stopped).toBe(null);
        for (const leg of ['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J4.a', 'J4.b', 'J5.a', 'J5.b', 'J5.c', 'J7.b', 'J7.c']) expect(legOutcome(res, leg)).toBe('PASS');
        // The default fixture receipt carries no meta: J7.a's recovery and J6's enforcement are unproven, so both HOLD.
        expect(legOutcome(res, 'J7.a')).toBe('HOLD');
        expect(legOutcome(res, 'J6')).toBe('HOLD');
        for (const leg of ['J8.a', 'J8.b', 'J8.c']) {
            expect(legOutcome(res, leg)).toBe('NOT RUN');
            expect(res.verdicts.get(leg).reason).toContain('PO hold');
        }
        for (const leg of ['J1.f', 'J2', 'J7.d', 'J9.a', 'J9.b']) expect(legOutcome(res, leg)).toBe('NOT RUN');
        expect(legOutcome(res, 'J1.e')).toBe('HOLD');
        expect(res.run.outcome).toBe('INCOMPLETE');
        const report = run.renderReport(res, { expectedSha: SHA });
        expect(report.split('\n').filter((l) => /^\| [1-9] \| J[1-9] /.test(l))).toHaveLength(9);
        expect(report).toContain('J8.a NOT RUN');
    });
    it('independent J4 paths have separate receipts; one missing path never passes', () => {
        const a = byId('J4.a');
        const b = byId('J4.b');
        expect(a.tests).toHaveLength(1);
        expect(b.tests).toHaveLength(1);
        expect(run.scoreDispatch(a, artifact(a), SHA).legs.get('J4.a').outcome).toBe('PASS');
        expect(run.scoreDispatch(b, artifact(b), SHA).legs.get('J4.b').outcome).toBe('PASS');
        const missing = run.scoreDispatch(b, artifact(b, { 'save-retry-recovery-response-lost': null }), SHA);
        expect(missing.stop).toContain('no receipt');
        expect(missing.legs.get('J4.b')).toBe(undefined);
    });
    it('a J5.b regression with clean teardown still reaches J5.c, J6 and the last planned dispatch', async () => {
        const suite = 'abandon-and-two-tabs-navigate-away';
        const failing = receipt(suite, { rows: [{step: 'cold setup', verdict: 'FAIL', detail: 'Private model timeout'}] });
        const ex = executor({ files: { 'J5.b': (d) => artifact(d, { [suite]: failing }) } });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(res.stopped).toBe(null);
        expect(legOutcome(res, 'J5.b')).toBe('FAIL');
        expect(legOutcome(res, 'J5.c')).toBe('PASS');
        expect(ex.calls.slice(ex.calls.indexOf('J5.b'))).toEqual(['J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
        expect(run.journeyVerdict('J5', res.verdicts).outcome).toBe('FAIL');
    });
    it('a cleanly torn-down product FAIL is reported with its first error and the run moves on', async () => {
        const failing = receipt('save-retry-recovery-response-lost', { rows: [{ step: 'saved exactly once', verdict: 'FAIL', detail: 'two rows saved for one take' }] });
        const ex = executor({ files: { 'J4.b': (d) => artifact(d, { 'save-retry-recovery-response-lost': failing }) } });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(legOutcome(res, 'J4.b')).toBe('FAIL');
        expect(legOutcome(res, 'J4.a')).toBe('PASS');
        expect(ex.calls.slice(ex.calls.indexOf('J4.b') + 1)).toEqual(['J5.a', 'J5.b', 'J5.c', 'J6', 'J7.a', 'J7.b', 'J7.c']);
        expect(res.journeys.get('J4').firstError).toContain('saved exactly once: two rows saved for one take');
        expect(run.journeyVerdict('J4', res.verdicts).outcome).toBe('FAIL');
        expect(res.run.outcome).toBe('FAIL');
    });
});

describe('stops', () => {
    it('release drift before a dispatch stops the run; nothing later is dispatched and every later leg is NOT RUN', async () => {
        const ex = executor({ preflight: (n) => ({ served: n >= 6 ? OTHER : SHA, main: SHA }) });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.calls).toEqual(['J1', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J4.a']);
        expect(res.stopped).toContain('release drift');
        for (const leg of ['J5.a', 'J5.b', 'J6', 'J7.b', 'J9.b']) {
            expect(legOutcome(res, leg)).toBe('NOT RUN');
            expect(res.verdicts.get(leg).reason).toContain('not reached');
        }
        expect(res.run.outcome).toBe('INCOMPLETE');
    });
    it('main moving off the release also stops the run', async () => {
        const ex = executor({ preflight: (n) => ({ served: SHA, main: n >= 1 ? OTHER : SHA }) });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.calls).toEqual(['J1']);
        expect(res.stopped).toContain('main');
    });
    it('a receipt from another release stops the run', async () => {
        const ex = executor({ files: { 'J3.a': (d) => artifact(d, { 'focus-points-session': receipt('focus-points-session', { release: OTHER }) }) } });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.calls).toEqual(['J1', 'J1.c', 'J1.d', 'J3.a']);
        expect(res.stopped).toContain('release drift');
        expect(legOutcome(res, 'J3.a')).toBe('HOLD');
        expect(legOutcome(res, 'J3.b')).toBe('NOT RUN');
    });
    it('missing or failed cleanup evidence stops the run, even when the product rows passed', async () => {
        for (const bad of [receipt('pending-start-navigation', { omitCleanup: true }), receipt('pending-start-navigation', { cleanup: 'FAIL' })]) {
            const ex = executor({ files: { 'J5.a': (d) => artifact(d, { 'pending-start-navigation': bad }) } });
            const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
            expect(ex.calls[ex.calls.length - 1]).toBe('J5.a');
            expect(res.stopped).toContain('cleanup');
            expect(legOutcome(res, 'J5.a')).toBe('HOLD');
            expect(legOutcome(res, 'J6')).toBe('NOT RUN');
        }
    });
    it('G10: J1.d has its own account and its own cleanup row; a J1 or J1.d receipt without cleanup stops at that dispatch', () => {
        const d = byId('J1');
        expect(run.scoreDispatch(d, artifact(d), SHA).stop).toBe(null);
        const s = run.scoreDispatch(d, artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { omitCleanup: true }) }), SHA);
        expect(s.stop).toContain('cleanup');
        const own = byId('J1.d');
        expect(own.cleanupBy).toEqual({});
        expect(run.scoreDispatch(own, artifact(own), SHA).stop).toBe(null);
        const j1d = run.scoreDispatch(own, artifact(own, { 'returning-signout-j1d': receipt('returning-signout-j1d', { omitCleanup: true }) }), SHA);
        expect(j1d.stop).toContain('cleanup');
    });
    it('a receipt this dispatch should not write is an unexpected write and stops the run', () => {
        const d = byId('J6');
        const files = artifact(d);
        files.set('abandon-and-two-tabs-close-tab.receipt.json', JSON.stringify(receipt('abandon-and-two-tabs-close-tab')));
        expect(run.scoreDispatch(d, files, SHA).stop).toContain('unexpected receipt');
    });
    it('a redacted leak receipt (no rows) or an unreadable one stops the run', () => {
        const d = byId('J6');
        expect(run.scoreDispatch(d, artifact(d, { 'one-instance-strict': { ...receipt('one-instance-strict'), rows: [] } }), SHA).stop).toContain('redacted');
        expect(run.scoreDispatch(d, artifact(d, { 'one-instance-strict': '{not json' }), SHA).stop).toContain('unreadable');
    });
    it('J6: the legacy take-over receipt is an unexpected write, never a J6 result', () => {
        const d = byId('J6');
        const files = artifact(d);
        files.set('abandon-and-two-tabs-take-over.receipt.json', JSON.stringify(receipt('abandon-and-two-tabs-take-over')));
        expect(run.scoreDispatch(d, files, SHA).stop).toContain('unexpected receipt');
        const legacyOnly = artifact(d, { 'one-instance-strict': null });
        legacyOnly.set('abandon-and-two-tabs-take-over.receipt.json', JSON.stringify({ ...receipt('abandon-and-two-tabs-take-over'), meta: { oneInstance: 'STRICT_ENFORCED' } }));
        expect(run.scoreDispatch(d, legacyOnly, SHA).legs.get('J6')?.outcome).not.toBe('PASS');
    });
});

describe('honest scoring', () => {
    const d = byId('J3.a');
    const suite = 'focus-points-session';
    it('open human checks hold the suite until rwt:finalize; a bound final.json decides it; an unbound one is ignored', () => {
        const r = receipt(suite, { rows: [{ step: 'human: coaching is about this speech', verdict: 'HUMAN', detail: 'pending' }] });
        const files = artifact(d, { [suite]: r });
        const held = run.scoreDispatch(d, files, SHA);
        expect(held.legs.get('J3.a').outcome).toBe('HOLD');
        expect(held.suites[0].notes.join(' ')).toContain('awaiting rwt:finalize');
        const bytes = files.get(`${suite}.receipt.json`);
        const final = { suite, release: SHA, receiptSha256: createHash('sha256').update(bytes).digest('hex'), status: 'final', finalAcceptance: 'PASS',
            readbackSha256: createHash('sha256').update(files.get(`${suite}.readback-verdicts.json`)).digest('hex') };
        files.set(`${suite}.final.json`, JSON.stringify(final));
        expect(run.scoreDispatch(d, files, SHA).legs.get('J3.a').outcome).toBe('PASS');
        files.set(`${suite}.final.json`, JSON.stringify({ ...final, receiptSha256: '0'.repeat(64) }));
        expect(run.scoreDispatch(d, files, SHA).legs.get('J3.a').outcome).toBe('HOLD');
    });
    it('missing readback verdicts, an EXTERNAL provider outage, or a failed test status are HOLD, never PASS', () => {
        const noReadback = artifact(d);
        noReadback.delete(`${suite}.readback-verdicts.json`);
        expect(run.scoreDispatch(d, noReadback, SHA).legs.get('J3.a').outcome).toBe('HOLD');
        const ext = run.scoreDispatch(d, artifact(d, { [suite]: receipt(suite, { rows: [{ step: 'coaching rendered', verdict: 'EXTERNAL', detail: 'provider 503' }] }) }), SHA);
        expect(ext.legs.get('J3.a').outcome).toBe('HOLD');
        expect(ext.suites[0].notes.join(' ')).toContain('not a product failure');
        expect(run.scoreDispatch(d, artifact(d, { [suite]: receipt(suite, { testStatus: 'timedOut' }) }), SHA).legs.get('J3.a').outcome).toBe('HOLD');
    });
    // J7.a same-page recovery (#2081): only an EXERCISED recovery can pass; the denial half alone stays HOLD (Sam, 12-05).
    const j7a = (meta, rows = []) => run.scoreDispatch(byId('J7.a'),
        artifact(byId('J7.a'), { 'adverse-mic-model-mic-denied': { ...receipt('adverse-mic-model-mic-denied', { rows }), meta } }), SHA).legs.get('J7.a');
    it('J7.a passes only when the receipt records the same-page recovery as EXERCISED', () => {
        expect(j7a({ samePageRecovery: 'EXERCISED' })).toMatchObject({ outcome: 'PASS' });
    });
    it('NEGATIVE: J7.a with the recovery NOT_EXERCISED, missing or unknown is HOLD, never PASS, even when every row passed', () => {
        for (const meta of [{ samePageRecovery: 'NOT_EXERCISED' }, {}, { samePageRecovery: 'exercised' }, { samePageRecovery: true }]) {
            const v = j7a(meta);
            expect(v.outcome).toBe('HOLD');
            expect(v.reason).toContain('same-page recovery was not exercised');
        }
    });
    it('a J7.a product FAIL stays FAIL whatever the recovery meta says', () => {
        const failed = [{ step: 'after allowing the microphone a take saves', verdict: 'FAIL', detail: 'refused' }];
        expect(j7a({ samePageRecovery: 'NOT_EXERCISED' }, failed).outcome).toBe('FAIL');
        expect(j7a({ samePageRecovery: 'EXERCISED' }, failed).outcome).toBe('FAIL');
    });
    // J6 strict one-instance (PO 2026-12-06): only a receipt whose first browser proved enforcement ON can pass.
    const j6 = (meta, rows = []) => run.scoreDispatch(byId('J6'),
        artifact(byId('J6'), { 'one-instance-strict': { ...receipt('one-instance-strict', { rows }), meta } }), SHA).legs.get('J6');
    it('J6 passes only when the receipt records oneInstance STRICT_ENFORCED', () => {
        expect(j6({ oneInstance: 'STRICT_ENFORCED' })).toMatchObject({ outcome: 'PASS' });
    });
    it('NEGATIVE: J6 with enforcement OFF, unverified, missing or a near-miss value is HOLD, never PASS, even when every row passed', () => {
        for (const meta of [{ oneInstance: 'OFF' }, { oneInstance: 'UNVERIFIED' }, {}, { oneInstance: 'strict_enforced' }, { oneInstance: true }]) {
            const v = j6(meta);
            expect(v.outcome).toBe('HOLD');
            expect(v.reason).toContain('enforcement was not proven ON');
        }
    });
    it('a J6 product FAIL stays FAIL whatever the enforcement meta says', () => {
        const failed = [{ step: 'another device is refused at the app boundary', verdict: 'FAIL', detail: 'admitted' }];
        expect(j6({ oneInstance: 'OFF' }, failed).outcome).toBe('FAIL');
        expect(j6({ oneInstance: 'STRICT_ENFORCED' }, failed).outcome).toBe('FAIL');
    });
    it('J6 runs the strict test only, with no exception that excuses today\'s take-over', () => {
        const d = byId('J6');
        expect(d.tests).toEqual(['one account, one open app: a second tab and another device are refused until the first is closed']);
        expect(Object.keys(d.suites)).toEqual(['one-instance-strict']);
        expect(d.exceptions).toEqual([]);
    });
    it('J7.a dispatches with Save Yes / Coaching No (save_on): the recovery saves a take', () => {
        expect(seq.dispatchArgv(byId('J7.a'), { expectedSha: SHA })).toContain('rwt_practice_consent=save_on');
        expect(byId('J7.a').cap).toEqual({});
    });
    it('FULL: J8 without its parent runner\'s summary stops at J8 and is never a pass', async () => {
        const res = await run.runSequence({ mode: 'full', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        for (const leg of ['J8.a', 'J8.b', 'J8.c']) expect(legOutcome(res, leg)).not.toBe('PASS');
        expect(res.stopped).toContain('J8');
        expect(res.stopped).toContain('runner summary');
    });

    // Codex P2 on c85ff7fe: the live executor finalizes the uploaded, still-blank worksheet, so the readback was never merged
    // and a real telemetry FAIL stayed HOLD. The automated half of finalization (automatedEvaluation) settles it.
    describe('automated readback settlement while human checks are open', () => {
        const hex = (t) => createHash('sha256').update(t).digest('hex');
        const r = receipt(suite, { rows: [
            { step: 'journey telemetry received', verdict: 'HOLD', detail: 'awaiting the readback' },
            { step: 'human: coaching is about this speech', verdict: 'HUMAN', detail: 'pending' },
        ] });
        const setup = (telemetry, extra = {}) => {
            const files = artifact(d, { [suite]: r });
            const rows = r.rows.filter((x) => x.verdict !== 'HUMAN').map((x) => (x.step === 'journey telemetry received' ? { ...x, verdict: telemetry } : x));
            files.set(`${suite}.automated.json`, JSON.stringify({ suite, release: SHA, receiptSha256: hex(files.get(`${suite}.receipt.json`)),
                readbackSha256: hex(files.get(`${suite}.readback-verdicts.json`)), errors: [], rows, ...extra }));
            return files;
        };
        it('a telemetry FAIL from the readback stays FAIL even though a human check is still open', () => {
            const s = run.scoreDispatch(d, setup('FAIL'), SHA);
            expect(s.stop).toBe(null);
            expect(s.legs.get('J3.a').outcome).toBe('FAIL');
            expect(s.suites[0].firstError).toContain('journey telemetry received');
        });
        it('a human-only open row stays HOLD when every automated row settled PASS', () => {
            const s = run.scoreDispatch(d, setup('PASS'), SHA);
            expect(s.legs.get('J3.a').outcome).toBe('HOLD');
            expect(s.suites[0].notes.join(' ')).toContain('awaiting rwt:finalize');
        });
        it('settled rows bound to another receipt or readback, or with evaluation errors, are ignored: never a FAIL or PASS from them', () => {
            for (const extra of [{ receiptSha256: '0'.repeat(64) }, { readbackSha256: '0'.repeat(64) }, { release: OTHER }, { suite: 'other-suite' },
                { errors: ['readback verdicts are for a different release'] }]) {
                const s = run.scoreDispatch(d, setup('FAIL', extra), SHA);
                expect(s.legs.get('J3.a').outcome).toBe('HOLD');
                expect(s.suites[0].notes.join(' ')).toContain('automated readback settlement');
            }
        });
        // Codex P2 on de0f5446: a final.json is bound to the readback it was finalized with. Rescoring after the readback was
        // refreshed must not let an older passing final result overwrite a current, bound telemetry FAIL.
        it('a final.json finalized on another readback is ignored: the current bound telemetry FAIL stays FAIL', () => {
            const files = setup('FAIL');
            const finalFor = (readbackSha256) => JSON.stringify({ suite, release: SHA, receiptSha256: hex(files.get(`${suite}.receipt.json`)), readbackSha256,
                status: 'final', finalAcceptance: 'PASS' });
            files.set(`${suite}.final.json`, finalFor(hex('an older readback')));
            const stale = run.scoreDispatch(d, files, SHA);
            expect(stale.legs.get('J3.a').outcome).toBe('FAIL');
            expect(stale.suites[0].notes.join(' ')).toContain('not bound to this exact');
            files.set(`${suite}.final.json`, finalFor(null));
            expect(run.scoreDispatch(d, files, SHA).legs.get('J3.a').outcome).toBe('FAIL');
            files.set(`${suite}.final.json`, JSON.stringify({ ...JSON.parse(finalFor(null)), readbackSha256: undefined }));
            expect(run.scoreDispatch(d, files, SHA).legs.get('J3.a').outcome).toBe('FAIL');
            files.set(`${suite}.final.json`, finalFor(hex(files.get(`${suite}.readback-verdicts.json`))));
            expect(run.scoreDispatch(d, files, SHA).legs.get('J3.a').outcome).toBe('PASS');
        });
        it('a final.json that names a readback is ignored when no readback is present now', () => {
            const files = artifact(d, { [suite]: r });
            const rb = files.get(`${suite}.readback-verdicts.json`);
            files.delete(`${suite}.readback-verdicts.json`);
            files.set(`${suite}.final.json`, JSON.stringify({ suite, release: SHA, receiptSha256: hex(files.get(`${suite}.receipt.json`)), readbackSha256: hex(rb),
                status: 'final', finalAcceptance: 'PASS' }));
            const s = run.scoreDispatch(d, files, SHA);
            expect(s.legs.get('J3.a').outcome).toBe('HOLD');
            expect(s.suites[0].notes.join(' ')).toContain('not bound to this exact');
        });
        it('without a settlement file the raw receipt is scored as before (HOLD), never PASS', () => {
            expect(run.scoreDispatch(d, artifact(d, { [suite]: r }), SHA).legs.get('J3.a').outcome).toBe('HOLD');
        });
    });
});

// Codex P2 on c85ff7fe: J8 runs in rc-gates' own j8-runner job, which uploads rwt-j8-runner-attempt-N with the spec's receipt and
// the parent runner's summary line (`J8_RUNNER_RESULT {...}` in j8-runner.result.log), and no readback files. Its cleanup verdict
// is the runner's, so J8 is scored from that summary: positive zero-residue cleanup and a resolved create journal, or a STOP.
describe('J8 through its parent runner', () => {
    const d = byId('J8');
    const line = (o = {}) => `J8_RUNNER_RESULT ${JSON.stringify({ exitCode: 0, legs: { 'J8.a': 'PASS', 'J8.b': 'PASS', 'J8.c': 'PASS' },
        cleanup: 'complete', createJournal: 'resolved', stepDeadline: 'clear', ...o })}`;
    const files = ({ log, rec, extra } = {}) => {
        const f = new Map([[`${J8_SUITE}.receipt.json`, JSON.stringify(rec ?? receipt(J8_SUITE))]]);
        if (log !== null) f.set('j8-runner.result.log', log ?? `J8 runner started\n${line(extra)}\n`);
        return f;
    };
    it('takes each leg from the runner summary only with complete zero-residue cleanup and a resolved create journal', () => {
        const ok = run.scoreDispatch(d, files(), SHA);
        expect(ok.stop).toBe(null);
        for (const leg of ['J8.a', 'J8.b', 'J8.c']) expect(ok.legs.get(leg).outcome).toBe('PASS');
        const failed = run.scoreDispatch(d, files({ extra: { exitCode: 1, legs: { 'J8.a': 'PASS', 'J8.b': 'FAIL', 'J8.c': 'HOLD' } } }), SHA);
        expect(failed.stop).toBe(null);
        expect([failed.legs.get('J8.a').outcome, failed.legs.get('J8.b').outcome, failed.legs.get('J8.c').outcome]).toEqual(['PASS', 'FAIL', 'HOLD']);
        const missingLeg = run.scoreDispatch(d, files({ extra: { legs: { 'J8.a': 'PASS', 'J8.b': 'PASS' } } }), SHA);
        expect(missingLeg.legs.get('J8.c').outcome).toBe('HOLD');
    });
    for (const [name, opts, why] of [
        ['no runner summary', { log: null }, 'runner summary'],
        ['two runner summaries', { log: `${line()}\n${line()}\n` }, 'runner summary'],
        ['an unreadable runner summary', { log: 'J8_RUNNER_RESULT {not json\n' }, 'runner summary'],
        ['a refused run', { log: 'J8_RUNNER_RESULT {"exitCode":78,"refused":true}\n' }, 'refused'],
        ['incomplete cleanup', { extra: { cleanup: 'incomplete' } }, 'cleanup'],
        ['an unresolved create journal', { extra: { createJournal: 'unresolved' } }, 'create journal'],
        ['a receipt from another release', { rec: receipt(J8_SUITE, { release: OTHER }) }, 'release drift'],
        ['no spec receipt', { rec: null }, 'receipt'],
    ]) {
        it(`STOPs on ${name}; J8 never passes on it`, () => {
            const f = files(opts);
            if (opts.rec === null) f.delete(`${J8_SUITE}.receipt.json`);
            const s = run.scoreDispatch(d, f, SHA);
            expect(s.stop).toContain(why);
            for (const leg of ['J8.a', 'J8.b', 'J8.c']) expect(s.legs.get(leg)?.outcome).not.toBe('PASS');
        });
    }
});

// Sam on 192afe5e: main and served were checked only BEFORE each dispatch, so drift during the last one was never seen. They are
// rechecked once more after the last dispatch, and drift or an unreadable recheck there stops the run before it can be called passed.
describe('release recheck after the last dispatch', () => {
    const LAST = 14; // rehearsal dispatches
    for (const [name, pf, why] of [
        ['served moving during the last dispatch', (n) => ({ served: n >= LAST ? OTHER : SHA, main: SHA }), 'served'],
        ['main moving during the last dispatch', (n) => ({ served: SHA, main: n >= LAST ? OTHER : SHA }), 'main'],
    ]) {
        it(`${name} is caught after it, and the run is not accepted`, async () => {
            const ex = executor({ preflight: pf });
            const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
            expect(ex.calls).toHaveLength(LAST);
            expect(ex.preflights).toBe(LAST + 1);
            expect(res.stopped).toContain('after the last dispatch');
            expect(res.stopped).toContain(why);
            expect(res.run.reason).toContain('after the last dispatch');
            expect(res.run.scope.summary).toContain('No acceptance');
        });
    }
    it('an unreadable recheck after the last dispatch is not a pass either', async () => {
        const ex = executor({ preflight: (n) => { if (n >= LAST) throw new Error('production unreadable'); return { served: SHA, main: SHA }; } });
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(res.stopped).toContain('after the last dispatch');
        expect(res.stopped).toContain('production unreadable');
    });
    it('no drift: the recheck runs once after the last dispatch and does not stop the run', async () => {
        const ex = executor();
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.preflights).toBe(LAST + 1);
        expect(res.stopped).toBe(null);
    });
});

// Codex P2 on 192afe5e: a cleanup stop must not erase what the product did. The run still stops, but an observed product FAIL
// in the same receipt is scored FAIL with its first useful error; legs that passed are HOLD (their cleanup is unproven).
describe('a cleanup stop keeps the observed product failures', () => {
    const productFail = { step: 'duplicate session refused', verdict: 'FAIL', detail: 'a second session was created' };
    for (const [name, opts] of [['failed cleanup', { cleanup: 'FAIL' }], ['missing cleanup', { omitCleanup: true }]]) {
        it(`${name} + a product FAIL: the run stops, the leg is FAIL and the first error is the product's`, async () => {
            const bad = receipt('pending-start-navigation', { ...opts, rows: [productFail] });
            const ex = executor({ files: { 'J5.a': (d) => artifact(d, { 'pending-start-navigation': bad }) } });
            const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
            expect(res.stopped).toContain('cleanup');
            expect(legOutcome(res, 'J5.a')).toBe('FAIL');
            expect(res.journeys.get('J5').firstError).toContain('duplicate session refused');
            expect(res.run.outcome).toBe('FAIL');
            expect(legOutcome(res, 'J6')).toBe('NOT RUN');
        });
    }
    // Codex P2 on b79bc728: the dispatch loop returned at the first cleanup stop, so a later receipt of the same completed
    // dispatch was never scored. G10 left no live dispatch with two receipts, so the scorer is held to it over the old J1 shape.
    const TWO = Object.freeze({ ...byId('J1'), suites: { 'open-mic-first-session': ['J1.a', 'J1.b'], 'returning-signout-j1d': ['J1.d'] } });
    it('a cleanup stop in one receipt still scores the dispatch\'s other receipts: a later receipt\'s FAIL survives the first one\'s failed cleanup', () => {
        const j1dFail = receipt('returning-signout-j1d', { rows: [{ step: 'signed back in to the saved session', verdict: 'FAIL', detail: 'history was empty' }] });
        const files = (d) => artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { cleanup: 'FAIL' }), 'returning-signout-j1d': j1dFail });
        const s = run.scoreDispatch(TWO, files(TWO), SHA);
        expect(s.stop).toContain('open-mic-first-session: cleanup not proven');
        expect(s.suites.map((x) => x.suite)).toEqual(['open-mic-first-session', 'returning-signout-j1d']);
        expect(s.legs.get('J1.d').outcome).toBe('FAIL');
        expect(s.legs.get('J1.a').outcome).toBe('HOLD');
    });
    it('G10: J1\'s failed cleanup stops the serial run at J1; J1.d\'s own receipt is its own dispatch', async () => {
        const ex = executor({ files: { J1: (d) => artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { cleanup: 'FAIL' }) }) } });
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        expect(ex.calls).toEqual(['J1']);
        expect(res.stopped).toContain('cleanup not proven');
        for (const leg of ['J1.c', 'J1.d', 'J3.a']) expect(legOutcome(res, leg)).toBe('NOT RUN');
    });
    it('an untrusted later receipt still stops at once, and keeps the earlier cleanup stop in the reason', () => {
        const d = TWO;
        const s = run.scoreDispatch(d, artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { cleanup: 'FAIL' }),
            'returning-signout-j1d': receipt('returning-signout-j1d', { release: OTHER }) }), SHA);
        expect(s.stop).toContain('cleanup not proven');
        expect(s.stop).toContain('release drift');
        expect(s.legs.get('J1.d')?.outcome).not.toBe('PASS');
    });
    it('a failed feedback fence cleanup also keeps the product FAIL', () => {
        const d = byId('J5.a');
        const bad = receipt('pending-start-navigation', { rows: [productFail, { step: 'feedback fence cleanup', verdict: 'FAIL', detail: 'fence left' }] });
        const s = run.scoreDispatch(d, artifact(d, { 'pending-start-navigation': bad }), SHA);
        expect(s.stop).toContain('fence');
        expect(s.legs.get('J5.a').outcome).toBe('FAIL');
        expect(s.suites[0].firstError).toContain('duplicate session refused');
    });
    it('J8: incomplete cleanup or an unresolved journal still STOPs, but a FAIL leg from the bound summary stays FAIL; no leg passes', () => {
        const d = byId('J8');
        for (const extra of [{ cleanup: 'incomplete' }, { createJournal: 'unresolved' }]) {
            const f = new Map([[`${J8_SUITE}.receipt.json`, JSON.stringify(receipt(J8_SUITE))], ['j8-runner.result.log',
                `J8_RUNNER_RESULT ${JSON.stringify({ exitCode: 1, legs: { 'J8.a': 'PASS', 'J8.b': 'FAIL', 'J8.c': 'HOLD' }, cleanup: 'complete', createJournal: 'resolved', ...extra })}\n`]]);
            const s = run.scoreDispatch(d, f, SHA);
            expect(typeof s.stop).toBe('string');
            expect([s.legs.get('J8.a').outcome, s.legs.get('J8.b').outcome, s.legs.get('J8.c').outcome]).toEqual(['HOLD', 'FAIL', 'HOLD']);
        }
    });
});

// Codex P2 on 91d82517: every nightly dispatch is a diagnostic run, and the real finalizer bounds a diagnostic PASS to
// INCOMPLETE (scopedAcceptance) so it can never stand as Gate 3 acceptance. That scope word is not a journey observation: a
// bound, final, diagnostic-scope result whose automated rows all passed, with every human check PASS and nothing EXTERNAL,
// is the journey's PASS (labelled not-Gate-3). Anything else the finalizer reported stays as it was.
describe('diagnostic scope is not a journey verdict', () => {
    const d = byId('J4.a');
    const suite = Object.keys(d.suites)[0];
    const sha = (t) => createHash('sha256').update(t).digest('hex');
    const scored = ({ runScope = 'diagnostic', final = {} } = {}) => {
        const files = artifact(d);
        const rec = { ...JSON.parse(files.get(`${suite}.receipt.json`)), meta: runScope === null ? {} : { runScope } };
        const text = JSON.stringify(rec);
        files.set(`${suite}.receipt.json`, text);
        files.set(`${suite}.final.json`, JSON.stringify({ suite, release: SHA, receiptSha256: sha(text), readbackSha256: null, status: 'final', finalAcceptance: 'INCOMPLETE',
            automatedRowsAllPass: true, external: [], successfulCoachingOutstanding: false, humanObservations: [], errors: [], ...final }));
        return run.scoreDispatch(d, files, SHA);
    };
    it('a diagnostic run whose automated rows and human checks all passed is the journey PASS, labelled not Gate 3', () => {
        const s = scored();
        expect(s.stop).toBe(null);
        expect(s.suites[0].outcome).toBe('PASS');
        expect(s.suites[0].reason).toContain('diagnostic');
        expect(s.suites[0].reason).toContain('not a Gate 3 acceptance');
    });
    for (const [name, opts, want] of [
        ['an unscoped receipt', { runScope: null }, 'HOLD'],
        ['a full-gate receipt reporting INCOMPLETE', { runScope: 'full-gate' }, 'HOLD'],
        ['an automated row not passing', { final: { automatedRowsAllPass: false } }, 'HOLD'],
        ['a pending human check', { final: { humanObservations: [{ id: 'h1', runbookRow: '', result: 'pending' }] } }, 'HOLD'],
        ['an optional human check not observed', { final: { humanObservations: [{ id: 'h1', runbookRow: '', result: 'optional_not_observed' }] } }, 'HOLD'],
        ['an EXTERNAL provider outage', { final: { external: [{ step: 'coaching', detail: 'outage' }], successfulCoachingOutstanding: true } }, 'HOLD'],
        ['a binding error', { final: { status: 'binding_error' } }, 'HOLD'],
        ['a finalized FAIL', { final: { finalAcceptance: 'FAIL' } }, 'FAIL'],
    ]) {
        it(`${name} is not lifted to PASS (${want})`, () => {
            expect(scored(opts).suites[0].outcome).toBe(want);
        });
    }
});

// The one optional question for a person (the spoken "uh") may stay unanswered: it reads OPTIONAL NOT OBSERVED, never PASS, and holds
// neither J1.a nor J1.b. A required question left open, an answered FAIL and every other row are scored as before.
describe('the optional "uh" question left unanswered does not hold J1', () => {
    const d = byId('J1');
    const suite = 'open-mic-first-session';
    const J1 = ['J1.a', 'J1.b'];
    const UH = 'human: spoken "uh" detected and saved (human speech)';
    const sha = (t) => createHash('sha256').update(t).digest('hex');
    const asked = (step, observationId, verdict = 'HUMAN') => ({ step, verdict, detail: 'pending', evidence: { observationId, runbookRow: 'row', passCriterion: 'c', recorded: 'pending' } });
    const uh = (verdict) => asked(UH, 'open_mic_uh_detected', verdict);
    const relevant = (verdict) => asked('human: coaching is about this speech', 'open_mic_coaching_relevant', verdict);
    const files = (rows, { settled = true } = {}) => artifact(d, { [suite]: { ...receipt(suite, { rows }), meta: { runScope: 'diagnostic' } } }, { settled });
    const score = (f) => {
        const s = run.scoreDispatch(d, f, SHA);
        expect(s.stop).toBe(null);
        return { ...s.suites.find((x) => x.suite === suite), outcomes: J1.map((leg) => s.legs.get(leg).outcome) };
    };
    /** The bound final result `pnpm rwt:finalize` writes for a diagnostic run, with these answers. */
    const finalized = (rows, humanObservations, final = {}) => {
        const f = files(rows);
        f.set(`${suite}.final.json`, JSON.stringify({ suite, release: SHA, receiptSha256: sha(f.get(`${suite}.receipt.json`)), readbackSha256: sha(f.get(`${suite}.readback-verdicts.json`)),
            status: 'final', finalAcceptance: 'INCOMPLETE', automatedRowsAllPass: true, external: [], successfulCoachingOutstanding: false, humanObservations, errors: [], ...final }));
        return score(f);
    };
    const answer = (id, result) => ({ id, runbookRow: 'row', result });
    const NOTE = 'OPTIONAL NOT OBSERVED: human: spoken "uh"';

    it('unanswered, it holds neither leg, is in no count, and is never reported as a PASS', () => {
        const without = score(files([])), s = score(files([uh()]));
        expect(s.outcomes).toEqual(['PASS', 'PASS']);
        expect(s.checks).toEqual(without.checks);
        expect(s.notes.join(' ')).toContain(NOTE);
        expect(s.assertions.find((a) => a.assertion === UH).verdict).toBe('HUMAN');
        expect(without.notes.join(' ')).not.toContain('OPTIONAL');
    });
    const QUALITY = 'human: coaching is about this speech';
    it('PO 26 Dec: the coaching-quality question left open holds neither leg, is in no count, stays listed and is never a PASS', () => {
        const without = score(files([]));
        for (const rows of [[relevant()], [relevant(), uh()]]) {
            const s = score(files(rows));
            expect(s.outcomes).toEqual(['PASS', 'PASS']);
            expect(s.checks).toEqual(without.checks);
            expect(s.notes.join(' ')).toContain(`COACHING QUALITY, REVIEWED SEPARATELY: ${QUALITY}`);
            expect(s.assertions.find((a) => a.assertion === QUALITY).verdict).toBe('HUMAN');
        }
        const focus = 'human: Focus coaching helps cover the chosen points';
        expect(run.foldRows({ suite: 'focus-points-session', rows: [asked(focus, 'focus_coaching_covers_points')] })).toMatchObject({ outcome: 'PASS', pass: 0, total: 0, quality: [focus] });
    });
    it('negative control: an automated check beside it that did not pass still decides, and an unproven receipt still holds', () => {
        const step = (verdict) => ({ step: 'product step', verdict, detail: '' });
        expect(score(files([relevant(), step('HOLD')])).outcomes).toEqual(['HOLD', 'HOLD']);
        expect(score(files([relevant(), step('EXTERNAL')])).outcomes).toEqual(['HOLD', 'HOLD']);
        expect(score(files([relevant(), step('FAIL')])).outcomes).toEqual(['FAIL', 'FAIL']);
        expect(score(files([relevant(), uh()], { settled: false })).outcomes).toEqual(['HOLD', 'HOLD']);
        // An answer in the rows is scored like any other, and any other open question holds.
        expect(run.foldRows({ suite, rows: [relevant('FAIL')] }).outcome).toBe('FAIL');
        for (const rows of [[relevant('HOLD')], [relevant('EXTERNAL')], [relevant(), relevant()], [{ step: QUALITY, verdict: 'HUMAN', detail: '' }], [asked(QUALITY, 'another_id')],
            [asked('human: another question', 'open_mic_coaching_relevant')], [asked('human: another question', 'another_id')]]) expect(run.foldRows({ suite, rows }).outcome).toBe('HOLD');
        for (const other of ['focus-points-session', 'products-navigation', null]) expect(run.foldRows({ suite: other, rows: [relevant()] }).outcome).toBe('HOLD');
    });
    it('answered FAIL, it is scored as before: FAIL in the rows, HOLD in a finalized diagnostic run', () => {
        expect(run.foldRows({ suite, rows: [uh('FAIL')] }).outcome).toBe('FAIL');
        const s = finalized([relevant(), uh()], [answer('open_mic_coaching_relevant', 'PASS'), answer('open_mic_uh_detected', 'FAIL')]);
        expect(s.outcomes).toEqual(['HOLD', 'HOLD']);
        expect(s.notes.join(' ')).not.toContain('OPTIONAL');
    });
    it('finalized with the required answer PASS and it left blank, both legs pass and the report says it was not observed', () => {
        const s = finalized([relevant(), uh()], [answer('open_mic_coaching_relevant', 'PASS'), answer('open_mic_uh_detected', 'optional_not_observed')]);
        expect(s.outcomes).toEqual(['PASS', 'PASS']);
        expect(s.reason).toContain('required human check passed; the optional one was not observed');
        expect(s.notes.join(' ')).toContain(NOTE);
        const both = finalized([relevant(), uh()], [answer('open_mic_coaching_relevant', 'PASS'), answer('open_mic_uh_detected', 'PASS')]);
        expect(both.outcomes).toEqual(['PASS', 'PASS']);
        expect(both.notes.join(' ')).not.toContain('OPTIONAL');
    });
    it('finalized with the required answer blank, FAIL or itself "optional", or an automated row not passing, it changes nothing', () => {
        const blankUh = answer('open_mic_uh_detected', 'optional_not_observed');
        for (const [humans, final, want] of [
            [[answer('open_mic_coaching_relevant', 'pending'), blankUh], { status: 'binding_error', errors: ['no result'] }, 'HOLD'],
            [[answer('open_mic_coaching_relevant', 'pending'), blankUh], {}, 'HOLD'],
            [[answer('open_mic_coaching_relevant', 'optional_not_observed'), blankUh], {}, 'HOLD'],
            [[answer('open_mic_coaching_relevant', 'FAIL'), blankUh], { finalAcceptance: 'FAIL' }, 'FAIL'],
            [[answer('open_mic_coaching_relevant', 'PASS'), blankUh], { automatedRowsAllPass: false }, 'HOLD'],
        ]) expect(finalized([relevant(), uh()], humans, final).outcomes).toEqual([want, want]);
        expect(finalized([relevant()], [answer('open_mic_coaching_relevant', 'PASS'), blankUh]).outcomes).toEqual(['HOLD', 'HOLD']); // the receipt never asked it
    });
    it('nothing else counts as optional: another id, step or suite, a repeat, a HOLD on it, or any other open row', () => {
        const hold = (rows, s = suite) => expect(run.foldRows({ suite: s, rows }).outcome).toBe('HOLD');
        expect(run.foldRows({ suite, rows: [uh()] })).toEqual({ outcome: 'PASS', pass: 0, total: 0, human: [], optional: [UH], quality: [], external: [], notPassing: [], firstError: null });
        hold([asked(UH, 'open_mic_coaching_relevant')]);
        hold([asked('human: another question', 'open_mic_uh_detected')]);
        hold([{ step: UH, verdict: 'HUMAN', detail: '' }]);
        hold([uh()], 'focus-points-session');
        hold([uh()], null);
        hold([uh(), uh()]);
        hold([uh('HOLD')]);
        hold([uh('EXTERNAL')]);
        hold([uh(), { step: 'product step', verdict: 'HOLD', detail: '' }]);
    });
    it('a raw receipt with no settlement stays held, so a receipt that lost its required question cannot pass', () => {
        expect(score(files([uh()], { settled: false })).outcomes).toEqual(['HOLD', 'HOLD']);
        const f = files([uh()]), key = `${suite}.automated.json`; // the settlement of such a receipt names the missing question as an error
        f.set(key, JSON.stringify({ ...JSON.parse(f.get(key)), errors: ['receipt is missing the required human observation open_mic_coaching_relevant'] }));
        expect(score(f).outcomes).toEqual(['HOLD', 'HOLD']);
    });
});

// Codex P2 on 91d82517: the RWT finalizer does not register J1.d's receipt contract (requiredHumanObservations has no
// returning-signout-j1d case), so finalizing it always writes a binding_error. J1.d has no human check and no readback; its
// raw content-free receipt is scored (G10: with its own cleanup row), and any final.json or automated settlement is ignored.
describe('J1.d is scored from its raw receipt, never through the finalizer', () => {
    const d = byId('J1.d');
    const sha = (t) => createHash('sha256').update(t).digest('hex');
    const complete = () => artifact(d, { 'returning-signout-j1d': receipt('returning-signout-j1d', { rows: requiredRows('returning-signout-j1d', ['run-owned cleanup']) }) });
    it('a bound binding_error final.json for J1.d does not hold an otherwise passing J1.d', () => {
        const files = complete();
        const text = files.get('returning-signout-j1d.receipt.json');
        files.set('returning-signout-j1d.final.json', JSON.stringify({ suite: 'returning-signout-j1d', release: SHA, receiptSha256: sha(text), status: 'binding_error',
            finalAcceptance: 'INCOMPLETE', errors: ['unknown RWT suite returning-signout-j1d'] }));
        const s = run.scoreDispatch(d, files, SHA);
        expect(s.stop).toBe(null);
        expect(s.legs.get('J1.d').outcome).toBe('PASS');
        expect(s.suites.find((x) => x.suite === 'returning-signout-j1d').notes.join(' ')).toContain('not registered with the RWT finalizer');
    });
    it('a J1.d product FAIL is still FAIL from the raw receipt', () => {
        const s = run.scoreDispatch(d, artifact(d, { 'returning-signout-j1d': receipt('returning-signout-j1d', { rows: [{ step: 'history preserved', verdict: 'FAIL', detail: 'empty' }] }) }), SHA);
        expect(s.legs.get('J1.d').outcome).toBe('FAIL');
    });
    it('drift guard: the finalizer still does not know J1.d (if it learns it, drop the raw-scored exception)', () => {
        const src = fs.readFileSync(path.join(REPO, 'tests/live/helpers/rwtAcceptance.ts'), 'utf8');
        expect(src.includes('returning-signout-j1d')).toBe(false);
        expect(src.includes('J1D_SUITE')).toBe(false);
        expect(src.includes('short-stop-own-account-j1c')).toBe(false);
        expect(require('../artifact-files.cjs').UNFINALIZED_SUITES).toEqual(['returning-signout-j1d', 'short-stop-own-account-j1c']);
    });
});

describe('quota', () => {
    it('counts the real coaching requests, Claude for J1/J3.b, and the readiness upper bound', () => {
        const r = seq.quotaEstimate(seq.buildPlan({ mode: 'rehearsal', claudeGrant: GRANT }));
        expect(r).toMatchObject({ dispatches: 14, minutes: 210, coachingRequests: 15, claude: { requests: 8, worstCalls: 24 }, gemini: { requests: 7, worstCalls: 21 } });
        expect(r.gemini.readinessCallsWorst).toBe(r.gemini.readinessChecksWorst * seq.READINESS_REQUESTS_PER_CHECK);
        const full = seq.quotaEstimate(seq.buildPlan({ mode: 'full', claudeGrant: GRANT }));
        expect(full).toMatchObject({ dispatches: 15, minutes: 225, coachingRequests: 17, gemini: { requests: 9 } });
    });
});

/**
 * Sam (12-05): each dispatch's selector matches EXACTLY ONE test per planned title in its spec as it is today, so a renamed
 * test can never leave a step that runs zero tests (the J7.a title change in #2081). Titles are read from the spec source.
 */
describe('every planned test title selects exactly one test in its spec', () => {
    const TITLE = /\btest(?:\.(?:only|fixme|skip))?\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
    const titlesIn = (spec) => [...fs.readFileSync(path.join(REPO, spec), 'utf8').matchAll(TITLE)].map((m) => m[2]);
    for (const d of seq.DISPATCHES.filter((x) => !x.grep)) {
        it(`${d.id}: ${d.tests.length} title(s), each matching exactly one test; every describe present`, () => {
            const titles = titlesIn(d.spec);
            const source = fs.readFileSync(path.join(REPO, d.spec), 'utf8');
            for (const t of d.tests) expect(titles.filter((x) => x === t)).toHaveLength(1);
            for (const name of d.describe) expect(source.includes(`test.describe('${name}'`)).toBe(true);
            // The anchored grep matches exactly the planned titles among the spec's tests (no other test ends the same way).
            const grep = new RegExp(`(?:${d.tests.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);
            expect(titles.filter((x) => grep.test(x))).toHaveLength(d.tests.length);
        });
    }
    it('NEGATIVE: a stale title (the pre-#2081 J7.a name) selects zero tests', () => {
        const stale = 'mic denied: stated truthfully, capture never starts, no take saved, no Cloud; same-page recovery untested';
        expect(titlesIn(byId('J7.a').spec).filter((x) => x === stale)).toHaveLength(0);
    });
});

describe('nine-row report: verdict coverage from the canonical plan, scoring unchanged (Sam, 9-row report plan)', () => {
    const { JOURNEYS } = require('../journey-plan.cjs');
    const ledger = (entries) => new Map(Object.entries(entries).map(([leg, outcome]) => [leg, { outcome, reason: `fixture ${outcome}` }]));
    const legsOf = (jid) => JOURNEYS.find((j) => j.id === jid).legs.map((l) => l.id);
    const allPass = (jid) => Object.fromEntries(legsOf(jid).map((l) => [l, 'PASS']));

    it('G1: coverage and counts are a recount of the leg verdicts over the canonical branches', async () => {
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        const s = run.rowSummary(res);
        for (const r of s.rows) {
            const reported = legsOf(r.journey).filter((l) => (res.verdicts.get(l)?.outcome ?? 'NOT RUN') !== 'NOT RUN').length;
            expect(r.reported).toBe(reported);
            expect(r.branches).toBe(legsOf(r.journey).length);
            expect(r.coverage).toBe(reported === 0 ? 'not reported' : reported === r.branches ? 'complete' : 'incomplete');
            expect(r.outcome).toBe(run.journeyVerdict(r.journey, res.verdicts).outcome);
        }
        expect(s.complete + s.incomplete + s.notReported).toBe(9);
        expect(Object.values(s.outcomes).reduce((a, b) => a + b, 0)).toBe(9);
        // J1 reports J1.a–J1.e but not J1.f; J2 and J8 report nothing in a rehearsal.
        expect(s.rows.find((r) => r.journey === 'J1').coverage).toBe('incomplete');
        for (const jid of ['J2', 'J8']) expect(s.rows.find((r) => r.journey === jid).coverage).toBe('not reported');
    });
    it('G1 control: a single NOT RUN branch makes the row incomplete, never complete', () => {
        const entries = allPass('J5');
        entries[legsOf('J5')[0]] = 'NOT RUN';
        expect(run.rowCoverage('J5', ledger(entries)).coverage).toBe('incomplete');
    });
    it('a HOLD with no execution is reported coverage, not a run: the report never says a row "ran"', async () => {
        const verdicts = ledger({ J6: 'HOLD' });
        const r = run.rowCoverage('J6', verdicts);
        expect([r.coverage, r.outcome]).toEqual(['complete', 'HOLD']);
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        expect(/\bran\b/.test(run.renderReport(res, { expectedSha: SHA }))).toBe(false);
    });
    it('G2: every non-PASS branch is listed in its row; a branch missing from the ledger is NOT RUN and the row is never "all passed"', () => {
        const legs = legsOf('J4');
        const entries = allPass('J4');
        delete entries[legs[1]];
        const r = run.rowCoverage('J4', ledger(entries));
        expect(r.notPassed).toEqual([{ leg: legs[1], outcome: 'NOT RUN' }]);
        expect(r.outcome).toBe('PARTIAL');
        expect(run.rowCoverage('J4', ledger(allPass('J4'))).notPassed).toEqual([]);
    });
    it('G2: every raw non-PASS outcome is rendered, whatever its value', () => {
        const legs = legsOf('J1');
        const entries = allPass('J1');
        entries[legs[0]] = 'FAIL'; entries[legs[1]] = 'HOLD'; entries[legs[2]] = 'BLOCKED';
        expect(run.rowCoverage('J1', ledger(entries)).notPassed.map((l) => l.outcome)).toEqual(['FAIL', 'HOLD', 'BLOCKED']);
    });
    it('G3: scoring unchanged: a FAIL branch still fails its row, and verdicts.json keeps the raw leg verdicts as they were', async () => {
        const entries = allPass('J7');
        entries[legsOf('J7')[2]] = 'FAIL';
        expect(run.rowCoverage('J7', ledger(entries)).outcome).toBe('FAIL');
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        const json = run.verdictsJson(res, SHA);
        expect(JSON.stringify(json.verdicts)).toBe(JSON.stringify(Object.fromEntries(res.verdicts)));
        expect(Object.keys(json)).toEqual(['release', 'releaseBinding', 'mode', 'order', 'stopped', 'run', 'verdicts', 'rowSummary', 'executionEvidence']);
        expect(json.run).toEqual(res.run);
    });
    it('prints and exports mixed subtest results without changing the failed journey verdict', async () => {
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        res.verdicts = ledger({ 'J5.a': 'PASS', 'J5.b': 'FAIL' });
        const report = run.renderReport(res, { expectedSha: SHA });
        const row = report.split('\n').find((line) => line.startsWith('| 5 | J5 '));
        expect(row).toContain('**FAIL**');
        expect(row).toContain('J5.a PASS<br>J5.b FAIL<br>J5.c NOT RUN');
        const json = run.verdictsJson(res, SHA);
        expect(json.rowSummary.rows[4].outcome).toBe('FAIL');
        expect(json.rowSummary.rows[4].subtests).toEqual([
            { leg: 'J5.a', outcome: 'PASS', reason: 'fixture PASS' },
            { leg: 'J5.b', outcome: 'FAIL', reason: 'fixture FAIL' },
            { leg: 'J5.c', outcome: 'NOT RUN' },
        ]);
        expect(json.rowSummary.rows.every((r) => r.subtests.length === r.branches)).toBe(true);
    });
    it('G4: exactly nine rows in J1 → J9 order, even when nothing at all was reported', () => {
        const s = run.rowSummary({ verdicts: new Map() });
        expect(s.rows.map((r) => r.journey)).toEqual(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8', 'J9']);
        expect([s.complete, s.incomplete, s.notReported]).toEqual([0, 0, 9]);
        expect(s.outcomes['NOT RUN']).toBe(9);
    });
    it('G4 control: a journey missing from the run\'s own map still renders as its own row', async () => {
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        res.journeys.delete('J9');
        const rows = run.renderReport(res, { expectedSha: SHA }).split('\n').filter((l) => /^\| [1-9] \| J[1-9] /.test(l));
        expect(rows.map((l) => l.split(' | ')[1].split(' ')[0])).toEqual(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8', 'J9']);
        expect(rows[8]).toContain('not reported');
    });
});

describe('receipt-backed execution metrics', () => {
    it('does not count receipt hygiene or cleanup as a witnessed product check', async () => {
        const hygiene = { step: 'receipt content-free', verdict: 'PASS', detail: 'no registered value in the receipt' };
        const cleanup = { step: 'run-owned cleanup', verdict: 'PASS', detail: 'zero residue' };
        const cases = [
            { step: 'preflight', verdict: 'HOLD', detail: 'required capability unavailable' },
            { step: 'recover saved take', verdict: 'PASS', detail: 'recovered exactly once' },
            { step: 'recover saved take', verdict: 'FAIL', detail: 'saved take missing' },
        ];
        for (const product of cases) {
            const files = { 'J4.a': (d) => {
                const [suite] = Object.keys(d.suites);
                return artifact(d, { [suite]: {
                    suite, release: SHA, meta: {}, rows: [product, cleanup, hygiene],
                    testStatus: product.verdict === 'FAIL' ? 'failed' : 'passed',
                } });
            } };
            const ex = executor({ files });
            const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
            const j4 = run.executionEvidence(res).rows.find((r) => r.journey === 'J4');
            const witnessed = product.verdict !== 'HOLD';
            expect(j4.subtests.find((s) => s.leg === 'J4.a')).toMatchObject({
                outcome: product.verdict, executed: witnessed, witnessedVerdict: witnessed ? product.verdict : null,
                witnessedAssertions: witnessed ? 1 : 0,
            });
            expect(j4.suites.find((s) => s.dispatch === 'J4.a').assertions.map((a) => a.assertion)).toEqual([product.step]);
            expect(ex.calls).toContain('J7.c');
        }
    });
    it('counts no preflight holds or fabricated manifest-only passes', () => {
        const e = run.executionEvidence({ verdicts: new Map([['J6', { outcome: 'PASS', reason: 'not evidence' }]]) });
        expect(e.rows).toHaveLength(9);
        expect(e.executedSubtests).toBe(0);
        expect(e.executedAssertions).toBe(0);
    });
    it('counts an honestly failed assertion and continues to later dispatches', async () => {
        const ex = executor({ files: {
            'J5.b': (d) => { const [suite] = Object.keys(d.suites);
                return artifact(d, { [suite]: receipt(suite, { testStatus: 'failed', rows: [{ step: 'resume check', verdict: 'FAIL', detail: 'interrupted take missing' }] }) }); },
        } });
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: ex });
        const e = run.executionEvidence(res);
        const j5 = e.rows.find((r) => r.journey === 'J5');
        expect(j5.subtests.find((l) => l.leg === 'J5.b')).toMatchObject({ executed: true, outcome: 'FAIL' });
        expect(j5.suites.find((x) => x.dispatch === 'J5.b').assertions.find((x) => x.assertion === 'resume check')).toEqual({ assertion: 'resume check', verdict: 'FAIL', reason: 'interrupted take missing' });
        expect(ex.calls.indexOf('J5.c')).toBeGreaterThan(ex.calls.indexOf('J5.b'));
        expect(ex.calls).toContain('J7.c');
        expect(run.renderReport(res, { expectedSha: SHA })).toContain('interrupted take missing');
    });
    it('counts shared J1 receipt assertion outcomes once and does not invent leg-specific execution', async () => {
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor() });
        const j1 = run.executionEvidence(res).rows[0];
        // G10: J1's shared receipt, plus J1.c's and J1.d's own receipts from their own dispatches.
        expect(j1.suites).toHaveLength(3);
        // One shared product row in J1's receipt; J1.c's and J1.d's own receipts each carry their whole contract (8 and 29 rows,
        // G10: the owner-bound, Start-press, no-Cloud-STT and pages-closed rows on both, and J1.c's probe isolation).
        expect(j1.assertions).toEqual({ executed: 40, reported: 40 });
        expect(j1.subtests.filter((s) => s.executed).map((s) => s.leg)).toEqual(['J1.c', 'J1.d']);
        expect(j1.subtests.find((s) => s.leg === 'J1.e').executed).toBe(false);
    });
    const J1C = 'short-stop-own-account-j1c';
    const ownJ1c = (rows) => ({ ...receipt(J1C), rows: [{ step: 'base_q4 primary', verdict: 'HOLD', detail: 'report-only' }, ...rows,
        { step: 'run-owned cleanup', verdict: 'PASS', detail: 'deleted, zero residue' }] });
    it('G10: J1.c execution is its own receipt\'s; J1.a\'s in-journey short Stop never credits J1.c', async () => {
        const inJourney = { step: 'short-stop-no-save', verdict: 'PASS', evidence: { leg: 'J1.c', stopPressedWhileRecording: true } };
        for (const stopPressedWhileRecording of [false, true]) {
            const files = {
                J1: (d) => artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { rows: [inJourney] }) }),
                'J1.c': (d) => artifact(d, { [J1C]: ownJ1c(stopPressedWhileRecording
                    ? [{ step: 'short-stop-no-save', verdict: 'PASS', evidence: { leg: 'J1.c', stopPressedWhileRecording } }] : []) }),
            };
            const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor({ files }) });
            const j1 = run.executionEvidence(res).rows[0];
            expect(j1.subtests.find((x) => x.leg === 'J1.c').executed).toBe(stopPressedWhileRecording);
            expect(j1.subtests.find((x) => x.leg === 'J1.b').executed).toBe(false);
            const shared = res.journeys.get('J1').assertionSuites.find((x) => x.suite === 'open-mic-first-session');
            expect(shared.assertions.some((x) => x.leg === 'J1.c')).toBe(false);
        }
    });
    it('G10: a shared J1 failure never reaches J1.c, which keeps its own verdict from its own receipt', async () => {
        const files = {
            J1: (d) => artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', {
                testStatus: 'failed', rows: [{ step: 'unrelated repeat', verdict: 'FAIL', detail: 'repeat failed' }] }) }),
            'J1.c': (d) => artifact(d, { [J1C]: ownJ1c([...requiredRows(J1C, ['run-owned cleanup', 'short-stop-no-save']),
                { step: 'short-stop-no-save', verdict: 'PASS', evidence: { leg: 'J1.c', stopPressedWhileRecording: true } }]) }),
        };
        const res = await run.runSequence({ mode: 'rehearsal', expectedSha: SHA, claudeGrant: GRANT, executor: executor({ files }) });
        expect(legOutcome(res, 'J1.a')).toBe('FAIL');
        expect(run.executionEvidence(res).rows[0].subtests.find((s) => s.leg === 'J1.c'))
            .toMatchObject({ executed: true, witnessedVerdict: 'PASS', witnessedAssertions: 8, outcome: 'PASS' });
    });
});

describe('trusted ordinary nightly versus strict release', () => {
    function movingMain(files = {}) {
        const ex = executor({ files, preflight: n => ({ served:SHA, main:n ? OTHER : SHA }) });
        const fixtureRun = ex.run;
        ex.run = async (...args) => ({ ...await fixtureRun(...args), orchestrationSha: OTHER });
        ex.orchestrationSha = OTHER;
        ex.discoverTrustedServed = async () => ({ allowed:true,state:'SERVED',releaseSha:SHA });
        return ex;
    }
    it('ordinary nightly continues after a main-only change and a real failed child; strict snapshot stops', async () => {
        const fail = { 'J5.b': d => artifact(d, { 'abandon-and-two-tabs-navigate-away':receipt('abandon-and-two-tabs-navigate-away',
            { rows:[{step:'actual simulated regression',verdict:'FAIL',detail:'synthetic failure'}] }) }) };
        const ordinary = movingMain(fail);
        const r = await run.runSequence({ expectedSha:SHA, releasePolicy:'trusted-nightly', orchestrationSha:OTHER, claudeGrant:GRANT, executor:ordinary });
        expect(r.stopped).toBe(null);
        expect(r.order.includes('J7.c')).toBe(true);
        expect(legOutcome(r,'J5.b')).toBe('FAIL');
        expect(run.executionEvidence(r).rows.length).toBe(9);
        const strict = await run.runSequence({ expectedSha:SHA, claudeGrant:GRANT, executor:movingMain(fail) });
        expect(strict.order).toEqual(['J1']);
        expect(strict.stopped).toContain('main');
    });
    it('rejects untrusted served lineage, unbound orchestration code, mixed raw receipts and missing cleanup', async () => {
        const opt = { expectedSha:SHA, releasePolicy:'trusted-nightly', orchestrationSha:OTHER, claudeGrant:GRANT };
        for (const untrusted of [
            {...movingMain(), discoverTrustedServed:async()=>({ allowed:false,state:'HOLD',releaseSha:SHA })},
            {...movingMain(), orchestrationSha:SHA},
        ]) {
            const r = await run.runSequence({...opt,executor:untrusted});
            expect(r.order.length).toBe(0);
            expect(r.stopped).toContain('trusted nightly');
        }
        for (const rec of [receipt('focus-points-session',{ release:OTHER }),receipt('focus-points-session',{ omitCleanup:true })]) {
            const r = await run.runSequence({...opt,executor:movingMain({'J3.a':d=>artifact(d,{'focus-points-session':rec})})});
            expect(r.order).toEqual(['J1','J1.c','J1.d','J3.a']);
            expect(typeof r.stopped).toBe('string');
        }
    });
    it('serving identity drifting during the last child still invalidates nightly evidence', async () => {
        const ex = movingMain();
        ex.preflight = async () => ({ served: ex.calls.length >= 14 ? OTHER : SHA, main:OTHER });
        const r = await run.runSequence({ expectedSha:SHA,releasePolicy:'trusted-nightly',orchestrationSha:OTHER,claudeGrant:GRANT,executor:ex });
        expect(r.stopped).toContain('after the last dispatch');
    });
});

// Sam, 20 Dec: a raw receipt shows only the rows it has, so a missing mandatory row is invisible to it. A suite with a registered
// required-row contract passes only on a bound, error-free settlement or a bound final result.
describe('a raw receipt alone never passes a suite with a registered required-row contract', () => {
    const { NO_READBACK_STAGE_SUITES, REGISTERED_ABSENT, REPORT_ONLY_ROW, ownRowsProven } = require('../no-readback-stage.cjs');
    const { UNFINALIZED_SUITES } = require('../artifact-files.cjs');
    const cases = seq.DISPATCHES.filter((d) => !d.parentRunner).flatMap((d) => Object.keys(d.suites).map((suite) => ({ d, suite })));
    const { REQUIRED_PRODUCT_STEPS } = require('../coaching-row-allowlist.cjs');
    const outcome = (d, suite, files) => run.scoreDispatch(d, files, SHA).suites.find((s) => s.suite === suite);
    const bare = (d, suite, rows) => outcome(d, suite, artifact(d, { [suite]: receipt(suite, { rows }) }, { settled: false })).outcome;
    it('absent settlement: every registered suite holds; only the reviewed unfinalized suite scores its raw receipt', () => {
        for (const { d, suite } of cases)
            expect({ suite, outcome: bare(d, suite, []) }).toEqual({ suite,
                outcome: UNFINALIZED_SUITES.includes(suite) && !NO_READBACK_STAGE_SUITES.includes(suite) ? 'PASS' : 'HOLD' });
    });
    it('a reviewed no-readback suite passes on its own receipt only with every required row exactly once as PASS', () => {
        for (const { d, suite } of cases.filter((c) => NO_READBACK_STAGE_SUITES.includes(c.suite))) {
            // The shared fixture writes the cleanup row; a missing or failed cleanup is its own stop, tested above.
            const rows = requiredRows(suite, ['run-owned cleanup']);
            expect({ suite, outcome: bare(d, suite, rows) }).toEqual({ suite, outcome: 'PASS' });
            for (const [i, row] of rows.entries()) {
                const rest = rows.filter((_, k) => k !== i);
                expect({ row: row.step, missing: bare(d, suite, rest) }).toEqual({ row: row.step, missing: 'HOLD' });
                expect({ row: row.step, renamed: bare(d, suite, [...rest, { ...row, step: `${row.step} (other)` }]) }).toEqual({ row: row.step, renamed: 'HOLD' });
                expect({ row: row.step, twice: bare(d, suite, [...rows, row]) }).toEqual({ row: row.step, twice: 'HOLD' });
                expect({ row: row.step, held: bare(d, suite, [...rest, { ...row, verdict: 'HOLD' }]) }).toEqual({ row: row.step, held: 'HOLD' });
                expect({ row: row.step, reportOnly: ownRowsProven(suite, [...requiredRows(suite, [row.step]), { ...row, verdict: 'HOLD' }]) })
                    .toEqual({ row: row.step, reportOnly: row.step === REPORT_ONLY_ROW });
                expect({ row: row.step, failed: bare(d, suite, [...rest, { ...row, verdict: 'FAIL' }]) }).toEqual({ row: row.step, failed: 'FAIL' });
            }
            for (const step of REGISTERED_ABSENT)
                expect({ step, outcome: bare(d, suite, [...rows, { step, verdict: 'PASS', detail: 'ok' }]) }).toEqual({ step, outcome: 'HOLD' });
        }
        // J4.b names the account, consent and coaching budget rows (Sam): omitting any of them never passes.
        const b = requiredRows('save-retry-recovery-response-lost').map((r) => r.step);
        for (const step of ['run-owned signup', 'canary claim in fresh login', 'practice privacy choice', 'coaching request budget', 'receipt content-free'])
            expect(b).toContain(step);
        // J4.a declares a readback, so complete rows never stand in for its settlement.
        const a = byId('J4.a'), suite = 'save-retry-recovery-request-lost';
        expect(bare(a, suite, REQUIRED_PRODUCT_STEPS.get(suite).map((step) => ({ step, verdict: 'PASS', detail: 'ok' })))).toBe('HOLD');
    });
    it('rejected settlement: one that reports a missing mandatory row, or is bound to other bytes, holds', () => {
        for (const { d, suite } of cases.filter((c) => !UNFINALIZED_SUITES.includes(c.suite))) for (const bad of [{ errors: ['missing required row'] }, { receiptSha256: '0'.repeat(64) }]) {
            const files = artifact(d);
            files.set(`${suite}.automated.json`, JSON.stringify({ ...JSON.parse(files.get(`${suite}.automated.json`)), ...bad }));
            expect({ suite, outcome: outcome(d, suite, files).outcome }).toEqual({ suite, outcome: 'HOLD' });
        }
    });
    // Sam, 20 Dec: the live path itself — hosted readback → the real finalizer → this scorer. A repeated mandatory PASS is refused there,
    // so no settlement exists and the suite holds; the same receipt with one copy settles and passes.
    it('a duplicated mandatory PASS is refused by the real finalizer and never scores PASS', async (t) => {
        const { coachingReadback } = require('../hosted-coaching-readback.cjs');
        const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'duplicate-row-'));
        t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
        const d = byId('J4.a'), suite = 'save-retry-recovery-request-lost', stages = ['session_during'];
        const ok = (step) => ({ step, verdict: 'PASS', detail: 'fixture' });
        const steps = ['telemetry decodable', 'signup-stage telemetry (user class)', 'receipt content-free', 'signup-stage telemetry received',
            'run-owned cleanup', 'run-owned signup', 'canary claim in fresh login', 'coaching request budget', 'practice privacy choice', ...REQUIRED_PRODUCT_STEPS.get(suite)];
        const base = [...new Set(steps)].map(ok);
        const port = coachingReadback({ cwd: REPO, env: { PATH: process.env.PATH, HOME: process.env.HOME, RUNNER_TEMP: temp, POSTHOG_PERSONAL_API_KEY: 'fixture', POSTHOG_PROJECT_ID: '1' },
            inject: { observer: { qualify: async (ask) => ({ status: 0, evidence: { verdict: 'QUALIFIED', release_sha: SHA, journey_id: ask.journeyId, traffic_type: 'canary',
                stages_declared: ask.stages, attempts_declared: ask.attemptIds } }) } } });
        const score = async (rows) => {
            const raw = { suite, release: SHA, meta: {}, rows, readback: { journeys: [{ journeyId: 'j-1', stages }], reportedJourneyIds: [], missingBindings: [] }, testStatus: 'passed' };
            const { files } = await port({ reservation: { servedSha: SHA }, files: new Map([[`${suite}.receipt.json`, JSON.stringify(raw)]]) });
            return { settled: files.has(`${suite}.automated.json`), outcome: outcome(d, suite, files).outcome };
        };
        expect(await score(base)).toEqual({ settled: true, outcome: 'PASS' });
        for (const step of [REQUIRED_PRODUCT_STEPS.get(suite)[0], 'coaching request budget', 'run-owned cleanup'])
            expect({ step, ...await score([...base, ok(step)]) }).toEqual({ step, settled: false, outcome: 'HOLD' });
    });
    it('a genuine bound settlement still passes, and an observed FAIL or unproven cleanup keeps its own result without one', () => {
        for (const { d, suite } of cases) {
            expect({ suite, outcome: outcome(d, suite, artifact(d)).outcome }).toEqual({ suite, outcome: 'PASS' });
            const failed = receipt(suite, { rows: [{ step: 'saved exactly once', verdict: 'FAIL', detail: 'two saved' }] });
            expect({ suite, outcome: outcome(d, suite, artifact(d, { [suite]: failed }, { settled: false })).outcome }).toEqual({ suite, outcome: 'FAIL' });
        }
        const d = byId('J3.a');
        expect(run.scoreDispatch(d, artifact(d, { 'focus-points-session': receipt('focus-points-session', { cleanup: 'FAIL' }) }, { settled: false }), SHA).stop).toContain('cleanup not proven');
    });
});

// G9 (NOT-RUN-GATES.md): J1.d ran only on J1.a's account, sign-in and saved takes, and wrote its receipt only inside its own
// step, so a J1.a stop left it absent: not reached, not an unprovable cleanup. G10 moved J1.d to its own dispatch and account, so
// no live dispatch has that shape; the scorer's cleanupBy path is still held to it over the old J1 shape (G9_SHAPE).
describe('G9: a J1.d receipt missing because J1.a stopped before it', () => {
    const d = Object.freeze({ ...byId('J1'), suites: { 'open-mic-first-session': ['J1.a', 'J1.b'], 'returning-signout-j1d': ['J1.d'] },
        cleanupBy: { 'returning-signout-j1d': 'open-mic-first-session' } });
    it('is J1.d HOLD not-reached with no stop when J1.a\'s receipt proves the cleanup', () => {
        const s = run.scoreDispatch(d, artifact(d, { 'returning-signout-j1d': null }), SHA);
        expect(s.stop).toBe(null);
        expect(s.legs.get('J1.d').outcome).toBe('HOLD');
        expect(s.legs.get('J1.d').notReached).toBe(true);
        expect(s.legs.get('J1.d').reason).toContain('not reached');
        expect(s.legs.get('J1.a').outcome).toBe('PASS');
    });
    it('keeps J1.a\'s observed FAIL and still stops when J1.a\'s own cleanup is unproven', () => {
        const s = run.scoreDispatch(d, artifact(d, { 'open-mic-first-session': receipt('open-mic-first-session', { cleanup: 'FAIL' }),
            'returning-signout-j1d': null }), SHA);
        expect(s.stop).toContain('cleanup not proven');
        expect(s.legs.get('J1.d').outcome).toBe('HOLD');
    });
    it('still stops when the owner receipt itself is missing (nothing proves the account is gone)', () => {
        const s = run.scoreDispatch(d, artifact(d, { 'open-mic-first-session': null, 'returning-signout-j1d': null }), SHA);
        expect(s.stop).toContain('no receipt');
    });
    it('an untrusted J1.d receipt that IS present still stops at once', () => {
        const s = run.scoreDispatch(d, artifact(d, { 'returning-signout-j1d': receipt('returning-signout-j1d', { release: OTHER }) }), SHA);
        expect(s.stop).toContain('release drift');
    });
});

// G10: J1.d runs on its own account in its own dispatch. Its receipt is the only proof that account is gone, so a missing one
// is a stop (never not-reached), and J1's own scoring no longer reads, waits on or credits J1.d.
describe('G10: J1.d is its own dispatch, with its own receipt and cleanup', () => {
    const own = byId('J1.d');
    it('J1 scores J1.a and J1.b only; a J1.d receipt in J1\'s artifact is an unexpected write', () => {
        const j1 = byId('J1');
        const s = run.scoreDispatch(j1, artifact(j1), SHA);
        expect(s.stop).toBe(null);
        expect([...s.legs.keys()].sort()).toEqual(['J1.a', 'J1.b']);
        const files = artifact(j1);
        files.set('returning-signout-j1d.receipt.json', JSON.stringify(receipt('returning-signout-j1d')));
        expect(run.scoreDispatch(j1, files, SHA).stop).toContain('unexpected receipt');
    });
    it('a missing J1.d receipt stops its own dispatch: nothing else proves its account is gone', () => {
        const s = run.scoreDispatch(own, artifact(own, { 'returning-signout-j1d': null }), SHA);
        expect(s.stop).toContain('no receipt');
    });
    // Lands with E-0001: J1's own spec no longer writes the J1D receipt (J1 would read it as an unexpected write and stop).
    it('the J1 spec writes no J1.d receipt and runs no J1.d step; J1.d\'s own spec does', () => {
        const j1 = fs.readFileSync(path.join(REPO, byId('J1').spec), 'utf8');
        expect(/\bJ1D_SUITE\b|new RwtReceipt\(J1D|runJ1dLeg\(|test\.step\('J1\.d /.test(j1)).toBe(false);
        const ownSpec = fs.readFileSync(path.join(REPO, own.spec), 'utf8');
        const helper = fs.readFileSync(path.join(REPO, 'tests/live/helpers/rwtJ1OwnAccount.ts'), 'utf8');
        expect(ownSpec).toContain('runJ1dOwnAccount');
        expect(helper).toContain('runJ1dLeg(');
    });
    it('a complete J1.d receipt passes on its own rows and cleanup', () => {
        const s = run.scoreDispatch(own, artifact(own), SHA);
        expect(s.stop).toBe(null);
        expect(s.legs.get('J1.d').outcome).toBe('PASS');
    });
});
