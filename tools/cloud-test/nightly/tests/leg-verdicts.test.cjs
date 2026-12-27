"use strict";
// Nightly AHT suite: NOT RUN and HOLD are never PASS; a dependent leg is NOT RUN when its dependency did not pass;
// a FAIL is never hidden by a later NOT RUN.
const { describe, it } = require('node:test');
const { expect } = require('./expect-lite.cjs');
const { ALL_LEGS, rowsForLeg } = require('../journey-plan.cjs');
const { VerdictLedger, legVerdict: rawLegVerdict, runVerdict, verdictLine } = require('../leg-verdicts.cjs');
const { countedLimits } = require('../limits.cjs');
const ALLOCATED = Object.freeze({ allocated: true, overrun: [] });
// Most tests are about rows, gates and dependencies, so each leg has its allocation unless a test says otherwise.
const legVerdict = (id, input) => rawLegVerdict(id, { budget: ALLOCATED, ...input });
const ALL_GATES = new Set(['canary-claim-ack', 'unqualified', 'disabled-until-reviewed', 'test-mode-fixture', 'no-safe-production-proof', 'no-harness-case', 'no-j8-harness-adapter', 'no-j1d-harness-adapter']);
const NO_GATES = new Set();
const results = (leg, o = 'PASS') => Object.fromEntries(rowsForLeg(leg).map((r) => [r, o]));
const prior = (...vs) => new Map(vs.map((v) => [v.leg, v]));
const pass = (leg) => legVerdict(leg, { prior: new Map(), satisfiedGates: ALL_GATES, results: results(leg) });
describe('leg verdict', () => {
    it('a leg whose run budget could not be read is HOLD, never PASS', () => {
        const v = rawLegVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J6'), budget: { ...ALLOCATED, hold: 'budget journal unreadable' } });
        expect(v.outcome).toBe('HOLD');
    });
    it('passes a leg only when every required row passed', () => {
        expect(pass('J1.a').outcome).toBe('PASS');
        const r = results('J1.a');
        r[Object.keys(r)[3]] = 'FAIL';
        expect(legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: r }).outcome).toBe('FAIL');
    });
    it('CONTROL (Sam, 16 Nov): J1.d is refused as NOT RUN until its own invocation has a reviewed adapter, even if every row reports PASS', () => {
        const unwired = new Set([...ALL_GATES].filter((k) => k !== 'no-j1d-harness-adapter'));
        const v = legVerdict('J1.d', { prior: prior(pass('J1.a')), satisfiedGates: unwired, results: results('J1.d') });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('no reviewed harness adapter');
        // The plan never schedules it: J1.d counts toward no limit and is named NOT RUN in every column until wired.
        expect(countedLimits(unwired).notRun).toContain('J1.d');
        expect(countedLimits(unwired).legs.includes('J1.d')).toBe(false);
    });
    it('treats a missing row result as NOT RUN, so the leg is not green', () => {
        const r = results('J3.a');
        delete r[Object.keys(r)[0]];
        const v = legVerdict('J3.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: r });
        expect(v.outcome).toBe('NOT RUN');
    });
    it('folds FAIL over HOLD over NOT RUN', () => {
        const r = results('J4.a');
        const keys = Object.keys(r);
        r[keys[0]] = 'NOT RUN';
        r[keys[1]] = 'HOLD';
        expect(legVerdict('J4.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: r }).outcome).toBe('HOLD');
        r[keys[2]] = 'FAIL';
        expect(legVerdict('J4.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: r }).outcome).toBe('FAIL');
    });
    it('fails a leg that reports a row outside the plan', () => {
        const v = legVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: { ...results('J6'), 'AHT-99:made-up': 'PASS' } });
        expect(v.outcome).toBe('FAIL');
    });
    it('reports a leg that did not run as NOT RUN with every row NOT RUN', () => {
        const v = legVerdict('J5.b', { prior: new Map(), satisfiedGates: ALL_GATES });
        expect(v.outcome).toBe('NOT RUN');
        expect(new Set(Object.values(v.rows))).toEqual(new Set(['NOT RUN']));
    });
    it('makes a dependent leg NOT RUN, not FAIL and not PASS, when its dependency failed', () => {
        const failedA = legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'FAIL') });
        // G10 (Dec 25): only J1.b still needs J1.a (it is J1.a's take's coaching and repeat). J1.c and J1.d run on their own
        // accounts, so J1.a failing never makes them NOT RUN.
        for (const leg of ['J1.b']) {
            const v = legVerdict(leg, { prior: prior(failedA), satisfiedGates: ALL_GATES, results: results(leg) });
            expect(v.outcome).toBe('NOT RUN');
            expect(v.reason).toContain('needs J1.a');
        }
        expect(legVerdict('J1.c', { prior: prior(failedA), satisfiedGates: ALL_GATES, results: results('J1.c') }).outcome).toBe('PASS');
        expect(legVerdict('J1.d', { prior: prior(failedA), satisfiedGates: ALL_GATES, results: results('J1.d') }).reason ?? '').not.toContain('needs J1.a');
    });
    it('keeps HOLD above NOT RUN for a dependent leg: its HOLD rows are HOLD even when its dependency did not pass', () => {
        const failedA = legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'FAIL') });
        const v = legVerdict('J1.b', { prior: prior(failedA), satisfiedGates: ALL_GATES, results: results('J1.b', 'HOLD') });
        expect(v.outcome).toBe('HOLD');
        expect(v.reason).toContain('needs J1.a');
    });
    it('keeps HOLD above NOT RUN for a dependent leg with a HOLD gate', () => {
        const failedA = legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'FAIL') });
        const holdGate = { kind: 'unqualified', outcome: 'HOLD', reason: 'not qualified' };
        const { legById } = require('../journey-plan.cjs');
        const b = legById('J1.b');
        const orig = b.gates;
        // The plan is frozen, so the HOLD gate is added on a copy of the leg the verdict reads through legById.
        const plan = require('../journey-plan.cjs');
        const saved = plan.legById;
        plan.legById = (id) => (id === 'J1.b' ? { ...b, gates: [...orig, holdGate] } : saved(id));
        try {
            delete require.cache[require.resolve('../leg-verdicts.cjs')];
            const fresh = require('../leg-verdicts.cjs');
            const v = fresh.legVerdict('J1.b', { budget: ALLOCATED, prior: prior(failedA), satisfiedGates: new Set(['canary-claim-ack']) });
            expect(v.outcome).toBe('HOLD');
        }
        finally {
            plan.legById = saved;
            delete require.cache[require.resolve('../leg-verdicts.cjs')];
        }
    });
    it('does not count a PASS recorded by a dependent leg whose dependency did not pass, but keeps its recorded rows', () => {
        const heldA = legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'HOLD') });
        const v = legVerdict('J1.b', { prior: prior(heldA), satisfiedGates: ALL_GATES, results: results('J1.b') });
        expect(v.outcome).toBe('NOT RUN');
        expect(Object.values(v.rows).every((o) => o === 'PASS')).toBe(true);
    });
    it('makes a dependent leg NOT RUN when its dependency has no verdict', () => {
        expect(legVerdict('J8.c', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J8.c') }).outcome).toBe('NOT RUN');
    });
    it('runs J1.e without J1.a, and J1.f only after J1.e passed', () => {
        const failedA = legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'FAIL') });
        const e = legVerdict('J1.e', { prior: prior(failedA), satisfiedGates: ALL_GATES, results: results('J1.e') });
        expect(e.outcome).toBe('PASS');
        expect(legVerdict('J1.f', { prior: prior(failedA, e), satisfiedGates: ALL_GATES, results: results('J1.f') }).outcome).toBe('PASS');
    });
    it('reports an unmet gate as its own outcome even when the leg claims passing rows', () => {
        expect(legVerdict('J1.e', { prior: new Map(), satisfiedGates: NO_GATES, results: results('J1.e') }).outcome).toBe('NOT RUN');
        expect(legVerdict('J7.a', { prior: new Map(), satisfiedGates: NO_GATES, results: results('J7.a') }).outcome).toBe('HOLD');
        expect(legVerdict('J9.a', { prior: new Map(), satisfiedGates: NO_GATES, results: results('J9.a') }).outcome).toBe('NOT RUN');
        expect(legVerdict('J9.b', { prior: new Map(), satisfiedGates: NO_GATES, results: results('J9.b') }).outcome).toBe('NOT RUN');
    });
    it('keeps J2 off while its cleanup is unreviewed, even with the canary claim acknowledged', () => {
        const v = legVerdict('J2', { prior: new Map(), satisfiedGates: new Set(['canary-claim-ack', 'no-harness-case']), results: results('J2') });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('reviewed cleanup');
    });
    it('makes a leg NOT RUN when the run budget gave no facts for it, never PASS', () => {
        const v = rawLegVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J6') });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('no budget allocation');
    });
    it("reads the harness's NOT_RUN as NOT RUN and any unknown outcome as FAIL, never PASS", () => {
        for (const [given, want] of [['NOT_RUN', 'NOT RUN'], ['ERROR', 'FAIL'], ['pass', 'FAIL'], [undefined, 'FAIL']]) {
            const r = results('J3.a');
            r[Object.keys(r)[0]] = given;
            expect(legVerdict('J3.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: r }).outcome).toBe(want);
        }
    });
    it('keeps J9.b NOT RUN even when a runner claims every gate, its production gate included', () => {
        const v = legVerdict('J9.b', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J9.b') });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('NOT RUN by design');
    });
    // Sam on a90e906a: no reviewed J8 adapter exists, so a caller supplying EVERY gate and an all-PASS receipt cannot make it run.
    it('CONTROL: keeps J8 NOT RUN when a caller supplies every gate (its adapter gate included) and an all-PASS receipt', () => {
        const prior = new Map();
        for (const id of ['J8.a', 'J8.b', 'J8.c']) {
            const v = legVerdict(id, { prior, satisfiedGates: ALL_GATES, results: results(id) });
            prior.set(id, v);
            expect(v.outcome).toBe('NOT RUN');
            expect(v.reason).toContain('no reviewed harness adapter');
        }
    });
    it('makes a leg NOT RUN when it got no budget allocation before the run', () => {
        const v = legVerdict('J3.b', { prior: new Map(), satisfiedGates: ALL_GATES, results: undefined, budget: { allocated: false, reason: 'left out', overrun: [] } });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('no budget allocation');
        expect(legVerdict('J3.b', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J3.b'), budget: { allocated: true, overrun: [] } }).outcome).toBe('PASS');
    });
});
describe('a FAIL survives a later NOT RUN', () => {
    const failedRows = (leg) => {
        const r = results(leg);
        r[Object.keys(r)[0]] = 'FAIL';
        return r;
    };
    const failedA = () => legVerdict('J1.a', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J1.a', 'FAIL') });
    it('keeps a recorded FAIL when the dependency did not pass', () => {
        const v = legVerdict('J1.b', { prior: prior(failedA()), satisfiedGates: ALL_GATES, results: failedRows('J1.b') });
        expect(v.outcome).toBe('FAIL');
        expect(v.reason).toContain('needs J1.a');
    });
    it('keeps a recorded FAIL when a gate is unmet, HOLD gates included', () => {
        expect(legVerdict('J7.a', { prior: new Map(), satisfiedGates: NO_GATES, results: failedRows('J7.a') }).outcome).toBe('FAIL');
        expect(legVerdict('J1.e', { prior: new Map(), satisfiedGates: NO_GATES, results: failedRows('J1.e') }).outcome).toBe('FAIL');
    });
    it('keeps a recorded FAIL when the leg had no budget allocation', () => {
        const v = legVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: failedRows('J6'), budget: { allocated: false, reason: 'left out', overrun: [] } });
        expect(v.outcome).toBe('FAIL');
    });
    it('fails a leg that overran its frozen allocation, whatever its rows, gates or dependencies say', () => {
        const overran = { allocated: true, overrun: ['coaching'] };
        expect(legVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: results('J6'), budget: overran }).outcome).toBe('FAIL');
        expect(legVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: undefined, budget: overran }).outcome).toBe('FAIL');
        expect(legVerdict('J7.a', { prior: new Map(), satisfiedGates: NO_GATES, results: results('J7.a'), budget: overran }).outcome).toBe('FAIL');
        const v = legVerdict('J1.b', { prior: prior(failedA()), satisfiedGates: ALL_GATES, results: results('J1.b'), budget: overran });
        expect(v.outcome).toBe('FAIL');
        expect(v.reason).toContain('frozen coaching allocation');
    });
    it('keeps the worse of two verdicts for one leg in the run ledger, so a FAIL is never overwritten', () => {
        const ledger = new VerdictLedger();
        const fail = legVerdict('J6', { prior: new Map(), satisfiedGates: ALL_GATES, results: failedRows('J6') });
        ledger.record(fail);
        expect(ledger.record({ ...fail, outcome: 'NOT RUN' }).outcome).toBe('FAIL');
        expect(ledger.record({ ...fail, outcome: 'PASS' }).outcome).toBe('FAIL');
        ledger.record({ ...fail, leg: 'J4.a', outcome: 'NOT RUN' });
        expect(ledger.record({ ...fail, leg: 'J4.a', outcome: 'FAIL' }).outcome).toBe('FAIL');
        ledger.record({ ...fail, leg: 'J4.b', outcome: 'PASS' });
        expect(ledger.record({ ...fail, leg: 'J4.b', outcome: 'HOLD' }).outcome).toBe('HOLD');
        expect(runVerdict(ledger.verdicts()).outcome).toBe('FAIL');
    });
    it('refuses a verdict with no leg or an unknown outcome', () => {
        const ledger = new VerdictLedger();
        expect(() => ledger.record({ leg: 'J6', outcome: 'GREEN' })).toThrow();
        expect(() => ledger.record({ outcome: 'PASS' })).toThrow();
    });
});
describe('proof scope', () => {
    it('labels a sandbox pass as not production billing proof, and a production pass without that label', () => {
        const sandbox = verdictLine(pass('J9.a'));
        expect(sandbox).toContain('J9.a PASS');
        expect(sandbox).toContain('not production billing proof');
        expect(verdictLine(pass('J6'))).not.toContain('sandbox');
    });
    it('reports the production J9 leg NOT RUN while there is no safe way to prove it', () => {
        // Every other gate is met, so only the production gate can keep it NOT RUN.
        const v = legVerdict('J9.b', { prior: new Map(), satisfiedGates: new Set(['test-mode-fixture', 'no-harness-case']), results: results('J9.b') });
        expect(v.outcome).toBe('NOT RUN');
        expect(v.reason).toContain('NOT RUN by design');
        expect(v.proofScope).toBe('deployed-production');
    });
});
describe('run verdict', () => {
    const everyLegRun = () => {
        const m = new Map();
        for (const l of ALL_LEGS)
            m.set(l.id, legVerdict(l.id, { prior: m, satisfiedGates: ALL_GATES, results: results(l.id) }));
        return m;
    };
    // J9.b is NOT RUN by design on every run, and J8 is NOT RUN until a reviewed adapter exists (Sam on a90e906a), so to test
    // the run rule itself this stands in a PASS for them.
    const NEVER_RUN = ['J1.d', 'J8.a', 'J8.b', 'J8.c', 'J9.b'];
    const allPass = () => {
        const m = everyLegRun();
        for (const id of NEVER_RUN) m.set(id, { ...m.get(id), outcome: 'PASS' });
        return m;
    };
    it('is PASS only when every planned leg passed', () => {
        expect(runVerdict(allPass()).outcome).toBe('PASS');
    });
    it('keeps full and scoped acceptance incomplete even if every leg passed, when cleanup is not verified', () => {
        const m = allPass();
        const r = runVerdict(m, ['J4.a'], 'cleanup incomplete (J4)');
        expect(r.outcome).toBe('INCOMPLETE');
        expect(r.scope.outcome).toBe('INCOMPLETE');
        expect(r.reason).toContain('cleanup incomplete (J4)');
        expect(r.scope.summary).toContain('cleanup incomplete (J4)');
        expect(r.notGreen).toEqual([]);
        expect(m.get('J4.a').outcome).toBe('PASS');
    });
    it('is INCOMPLETE on a night where everything else passed, because J1.d and J8 have no adapter and J9.b is NOT RUN by design', () => {
        const r = runVerdict(everyLegRun());
        expect(r.outcome).toBe('INCOMPLETE');
        expect(r.notGreen).toEqual(['J1.d NOT RUN', 'J8.a NOT RUN', 'J8.b NOT RUN', 'J8.c NOT RUN', 'J9.b NOT RUN']);
        expect(r.scope).toBe(null);
        // It says why, and says it is not a full PASS.
        expect(r.reason).toContain('not a full PASS');
        expect(r.reason).toContain('J9.b NOT RUN (NOT RUN by design');
    });
    it('is never green with a NOT RUN or HOLD leg', () => {
        for (const o of ['NOT RUN', 'HOLD']) {
            const m = allPass();
            m.set('J5.c', { ...m.get('J5.c'), outcome: o });
            expect(runVerdict(m).outcome).toBe('INCOMPLETE');
            expect(runVerdict(m).notGreen).toEqual([`J5.c ${o}`]);
        }
    });
    it('is not green with a planned leg missing', () => {
        const m = allPass();
        m.delete('J9.b');
        expect(runVerdict(m).outcome).toBe('INCOMPLETE');
    });
    it('labels a selected scope apart: every scope leg passed reads as a scope PASS while the full suite stays INCOMPLETE', () => {
        const m = everyLegRun();
        const scope = ALL_LEGS.map((l) => l.id).filter((id) => !NEVER_RUN.includes(id));
        const r = runVerdict(m, scope);
        expect(r.outcome).toBe('INCOMPLETE');
        expect(r.scope.outcome).toBe('PASS');
        expect(r.scope.run).toBe(scope.length);
        expect(r.scope.excluded.map((e) => e.leg)).toEqual(NEVER_RUN);
        expect(r.scope.summary).toBe(`All runnable legs passed: ${scope.length} of ${ALL_LEGS.length} planned legs run; excluded: J1.d NOT RUN, J8.a NOT RUN, J8.b NOT RUN, J8.c NOT RUN, J9.b NOT RUN. Full suite: INCOMPLETE.`);
        expect(r.scope.excluded.find((e) => e.leg === 'J9.b').reason).toContain('NOT RUN by design');
        expect(r.scope.excluded.find((e) => e.leg === 'J8.b').reason).toContain('no reviewed harness adapter');
    });
    it('never reads a scope as passed when a scope leg is missing, NOT RUN or HOLD, and fails it on a FAIL', () => {
        const scope = ['J1.a', 'J3.a'];
        const m = everyLegRun();
        m.set('J3.a', { ...m.get('J3.a'), outcome: 'HOLD' });
        expect(runVerdict(m, scope).scope.outcome).toBe('INCOMPLETE');
        expect(runVerdict(m, scope).scope.run).toBe(1);
        m.delete('J3.a');
        expect(runVerdict(m, scope).scope.outcome).toBe('INCOMPLETE');
        // A selected leg that never ran is not counted as run.
        expect(runVerdict(m, scope).scope.run).toBe(1);
        expect(runVerdict(m, scope).scope.selected).toBe(2);
        expect(runVerdict(m, scope).scope.summary).toContain('1 of 24 planned legs run (2 selected)');
        m.set('J3.a', { leg: 'J3.a', outcome: 'FAIL', reason: '', rows: {} });
        expect(runVerdict(m, scope).scope.outcome).toBe('FAIL');
        expect(runVerdict(m, scope).outcome).toBe('FAIL');
        expect(() => runVerdict(m, ['J10'])).toThrow();
    });
    it('is FAIL with any failed leg, or an unknown leg', () => {
        const m = allPass();
        m.set('J4.b', { ...m.get('J4.b'), outcome: 'FAIL' });
        expect(runVerdict(m).outcome).toBe('FAIL');
        const n = allPass();
        n.set('J10', { leg: 'J10', outcome: 'PASS', reason: '', proofScope: 'deployed-production', rows: {} });
        expect(runVerdict(n).outcome).toBe('FAIL');
    });
});
