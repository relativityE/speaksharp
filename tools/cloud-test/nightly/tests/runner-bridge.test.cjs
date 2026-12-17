'use strict';
// Milestone 1 of the nightly runner (#1865 harness handoff §3, Sam's 14 Nov plan): one journey (J6, harness case AHT-11)
// through the REAL harness runner (`campaign-core.runCampaign`, unmodified) offline, with the run budget, cleanup
// evidence and leg verdicts wired through runner-bridge.cjs. No browser, no network, no production: the case is a fake
// that sends only through the `nightly` hooks it is given, onto a recorded wire.
const J4A_STORES = require('../residue-inventory.cjs').j4aRequiredStores();
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');
const { IDS, runCampaign } = require('../../harness/bundle/harness/campaign-core.cjs');
const { admitRun } = require('../cleanup-evidence.cjs');
const { cleanupReserve } = require('../cleanup-plan.cjs');
const { rowsForLeg } = require('../journey-plan.cjs');
const { legsForCase } = require('../case-results.cjs');
const { casesForLegs, combineCleanup, nightlyAdapter } = require('../runner-bridge.cjs');

const hash = 'a'.repeat(64);
const commit = 'b'.repeat(40);
const NOW = Date.parse('2026-11-14T12:00:00Z');
const J6_ROWS = [...new Set(rowsForLeg('J6').map((r) => r.split(':')[1]))];
const POSITIVE = { schema: 'speaksharp.cloud-test.case-cleanup-evidence.v1', ownedProcessesRemaining: 0, launchCleanupFailure: false, mediaCleanupFailure: false, stopError: false, browserCloseError: false, guardClosed: true, cleanupIncomplete: false };

function campaignPlan(legs, deadlineAt = '2026-11-14T13:00:00Z') {
    return {
        version: 1, campaignId: 'UNIT-NIGHTLY-NOT-A-RUN', runtime: 'Claude SpeakSharp R4', targetUrl: 'https://speaksharp-public.vercel.app/', costCeilingUsd: 0,
        sourceSha: commit, servedSha: commit, admissionConfigFile: 'unit.json', admissionConfigSha256: hash, stepRoot: 'unit', stepManifestFile: 'steps.json',
        stepManifestSha256: hash, campaignLedger: 'ledger.json', identityLedger: 'identity.json', identityCap: 32, runRoot: 'unit',
        deadlineAt, cleanupReserveMs: 1000,
        cases: IDS.map((id) => ({ id, driverFile: `${id}.cjs`, driverSha256: hash, configFile: `${id}.json`, configSha256: hash, maxMs: 100 })),
        selection: { ids: casesForLegs(legs), ownerApprovalReference: 'unit-offline-proof-not-a-run', reason: 'nightly runner bridge offline proof' },
    };
}

/**
 * A fake harness adapter whose only case is AHT-11. `scenario`: starts and coaching it asks to send, `residue` (count
 * its residue query returns), `left` (resources it reports left), `tearJournal` (a write cut short mid-case), `skipVerify`.
 */
/** The raw row ids a case reports for the legs it covers (its own and the invariants). */
const rowsFor = (caseId) => [...new Set(legsForCase(caseId).flatMap((l) => rowsForLeg(l))
    .filter((r) => r.startsWith(`${caseId}:`) || r.startsWith('invariant:')).map((r) => r.split(':')[1]))];
function fakeIo(scenario, wire) {
    const calls = [];
    const evidenceAtSave = [];
    return {
        calls,
        evidenceAtSave,
        now: () => NOW,
        save: async () => { evidenceAtSave.push(scenario.evidenceFile ? fs.existsSync(scenario.evidenceFile) : null); },
        preflightCase: async () => {},
        admit: async () => { calls.push('admit'); return { result: 'ADMISSION PASS' }; },
        identity: async (phase) => {
            calls.push(`identity:${phase}`);
            if (phase === scenario.tearJournalAt)
                fs.appendFileSync(path.join(scenario.runDir, 'budget-journal.jsonl'), '{"t":"grant","leg":"J6"');
            return { result: 'MATCH', servedSha: phase === scenario.identityMismatchAt ? 'c'.repeat(40) : commit };
        },
        caseConfig: async (c) => ({ caseId: c.id, sourceSha: commit, servedSha: commit, targetUrl: 'https://speaksharp-public.vercel.app/', requiredAssertions: rowsFor(c.id) }),
        runCase: async (c, _plan, _admission, { nightly }) => {
            calls.push(`run:${c.id}`);
            const leg = nightly.legs[0];
            const refused = [];
            const j6 = c.id === 'AHT-11';
            // The runner records what it creates BEFORE the creating send; the teardown's report can't erase it.
            if (scenario.guarded) {
                // Sam, 16 Nov: the nightly-owned wrapper around the signup factory, through the real guarded route.
                const g = scenario.guarded;
                const { guardedSignup } = require('../guarded-signup.cjs');
                const attemptOnDisk = () => fs.readdirSync(scenario.evidenceDir).some((n) => n.includes('.attempt.') && n.endsWith('.sent.json'));
                const factory = async (page, email) => {
                    g.clicks.push({ email, attemptRecordedBeforeClick: attemptOnDisk() });
                    wire.push('create:account');
                    if (g.factory === 'lost') throw new Error('signup reply lost');
                    return { uid: 'uid-unit', signInOn: async () => undefined };
                };
                const signUp = guardedSignup({ prefix: 'rwt-journey-', runId: g.runId, runAttempt: '1', domain: 'example.com', configuredDomain: 'example.com',
                    createAccount: nightly.createAccount, factory });
                if (g.unwritableEvidence) fs.chmodSync(scenario.evidenceDir, 0o500);
                try {
                    for (let i = 0; i < (g.times ?? 1); i += 1)
                        g.results.push(await signUp({ page: 'fake-page' }, leg).catch((e) => ({ threw: e.message })));
                }
                finally {
                    if (g.unwritableEvidence) fs.chmodSync(scenario.evidenceDir, 0o700);
                }
            }
            else if (scenario.create) {
                // Sam, 15 Nov (#1867): the account-create request goes through the ONE guarded route, onto a fake transport.
                const g = scenario.create;
                const attemptsBefore = () => fs.readdirSync(scenario.evidenceDir).filter((n) => n.includes('.attempt.') && n.endsWith('.sent.json')).length;
                const transport = async function ({ token, signal }) {
                    g.transportCalls.push({ token, signalIsAbortSignal: signal instanceof AbortSignal, attemptRecordedBeforeSend: attemptsBefore() > 0, retries: arguments[0].retries });
                    wire.push('create:account');
                    if (g.transport === 'lost') throw new Error('response lost (restart after send, before response)');
                    if (g.transport === 'late') {
                        // A callback that resolves only after the client's abort: the request may still complete server-side.
                        // AbortSignal.timeout's timer is unref'd; a ref'd fallback keeps the loop alive until the abort fires.
                        await new Promise((resolve) => {
                            const keepAlive = setTimeout(resolve, 5_000);
                            signal.addEventListener('abort', () => { clearTimeout(keepAlive); resolve(); }, { once: true });
                        });
                        return { outcome: 'created', accountRef: 'acct-server-unit' };
                    }
                    if (g.transport === 'ambiguous') return { ok: true };
                    if (g.transport === 'refused') return { outcome: 'refused', status: 422 };
                    return { outcome: 'created', accountRef: 'acct-server-unit' };
                };
                if (g.unwritableEvidence) fs.chmodSync(scenario.evidenceDir, 0o500);
                try {
                    for (let i = 0; i < (g.times ?? 1); i += 1)
                        g.results.push(await nightly.createAccount(leg, `acct-unit-${c.id}`, transport));
                }
                finally {
                    if (g.unwritableEvidence) fs.chmodSync(scenario.evidenceDir, 0o700);
                }
            }
            else if (['J4.a', 'J4.b'].includes(leg)) {
                const created = await nightly.createAccount(leg, `acct-unit-${c.id}`, async () => ({ outcome: 'created', accountRef: 'unit-owner' }));
                assert.equal(created.answered, true);
            }
            else
                nightly.created(leg, { kind: 'account', ref: `acct-unit-${c.id}` });
            if (scenario.createFence)
                nightly.created(leg, { kind: 'feedback-fence', ref: 'fence-unit-J6' });
            for (let i = 0; i < (j6 ? scenario.starts : 0); i += 1) {
                const r = await nightly.send(leg, 'starts', async () => wire.push('starts'));
                if (!r.sent) refused.push('starts');
            }
            for (let i = 0; i < (j6 ? scenario.coaching : 0); i += 1) {
                const r = await nightly.send(leg, 'coaching', async () => wire.push('coaching'));
                if (!r.sent) refused.push('coaching');
            }
            if (scenario.tearJournal)
                fs.appendFileSync(path.join(scenario.runDir, 'budget-journal.jsonl'), '{"t":"grant","leg":"J6"');
            if (scenario.throwAfterSends)
                throw new Error(scenario.throwMessage ?? 'injected case failure after its sends');
            const del = await nightly.cleanup(leg, async () => { wire.push('cleanup:delete-account'); return true; });
            const query = scenario.skipVerify ? { sent: false } : await nightly.cleanup(leg, async () => { wire.push('cleanup:residue-query'); return scenario.residue ?? 0; });
            const assertions = rowsFor(c.id).map((id) => ({ id, result: scenario.harnessCapStop && id === 'start-press-budget' ? 'NOT RUN' : 'PASS', detail: 'offline fake', evidenceRefs: ['unit.json'] }));
            return {
                assertions, cleanupEvidence: POSITIVE, refused,
                // The harness's own Start-press cap stop (source-adapters.cjs): start-press-budget NOT RUN plus this signal.
                ...(scenario.harnessCapStop ? { executionSignals: { startPressCapExceeded: true } } : {}),
                nightlyCleanup: {
                    steps: scenario.omitSteps ? [] : [{ kind: 'account', ref: `acct-unit-${c.id}`, action: 'delete', outcome: del.sent ? 'done' : 'not attempted' }],
                    left: scenario.leftFor?.[c.id] ?? (j6 ? scenario.left : undefined) ?? [],
                    ...(scenario.claimNothingCreated ? { verification: { kind: 'nothing-created' } }
                        : scenario.emptyQueriesFor === c.id ? { verification: { kind: 'zero-residue', queries: [] } }
                            : query.sent ? { verification: { kind: 'zero-residue', queries: (['J4.a', 'J4.b'].includes(leg) ? J4A_STORES.map((x) => [x.table === 'sessions' ? 'session' : x.table === 'active_recording_lease' ? 'lease' : 'account', x.id]) : [['account', undefined]]).map(([kind, store]) => ({ kind, ...(store ? { store } : {}), scope: scenario.scopeFor?.[c.id] ?? (['J4.a', 'J4.b'].includes(leg) ? `acct-unit-${c.id}` : `unit-run:${c.id}`), count: query.value })) } } : {}),
                },
            };
        },
    };
}

const dirs = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-bridge-'));
    const evidenceDir = path.join(root, 'evidence');
    fs.mkdirSync(evidenceDir);
    return { root, evidenceDir, runDir: (runId) => path.join(root, `run-${runId}`) };
};
async function nightlyRun(d, runId, { legs = ['J6'], coachingCeiling, createDeadlineMs, ...scenario } = {}) {
    const wire = [];
    const runDir = d.runDir(runId);
    const evidenceFile = path.join(d.evidenceDir, `${runId}.cleanup.json`);
    const raw = fakeIo({ starts: 4, coaching: 2, runDir, evidenceFile, evidenceDir: d.evidenceDir, ...scenario }, wire);
    const { io, outcome, finish } = nightlyAdapter(raw, { runDir, evidenceDir: d.evidenceDir, runId, selected: legs, satisfiedGates: [], coachingCeiling, createDeadlineMs });
    const r = await runCampaign(campaignPlan(legs.filter((l) => l !== 'J2'), scenario.deadlineAt), io, { executeR0: true });
    // As the nightly runner does: finish once, after the whole campaign.
    await finish(r.report);
    return { r, wire, calls: raw.calls, evidenceAtSave: raw.evidenceAtSave, outcome: outcome(), report: r.report };
}

describe('nightly runner bridge: one journey (J6) through the real harness runner, offline', () => {
    it('counts: every ordinary send and every cleanup request leaves only after its reservation', async () => {
        const d = dirs();
        const { wire, calls, outcome, report } = await nightlyRun(d, 'r1');
        assert.deepEqual(calls.filter((c) => c.startsWith('run:')), ['run:AHT-11']);
        assert.deepEqual(wire, ['starts', 'starts', 'starts', 'starts', 'coaching', 'coaching', 'cleanup:delete-account', 'cleanup:residue-query']);
        const journal = fs.readFileSync(path.join(d.runDir('r1'), 'budget-journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.equal(journal.filter((e) => e.t === 'grant').length, wire.length, 'one granted reservation per send');
        assert.equal(outcome.legs.J6.outcome, 'PASS');
        assert.equal(outcome.cleanup.result, 'complete');
        assert.equal(report.nightly.run.scope.outcome, 'PASS');
        assert.equal(report.cases.find((c) => c.caseId === 'AHT-11').result, 'PASS');
    });
    it('stops: a coaching ceiling below the named legs\' need refuses the run before anything is sent or recorded', async () => {
        const d = dirs();
        const { wire, calls, outcome } = await nightlyRun(d, 'r1', { coachingCeiling: 1 });
        assert.deepEqual(wire, []);
        assert.equal(calls.length, 0, 'not even the harness admission ran');
        assert.equal(outcome.admitted, false);
        assert.equal(fs.existsSync(path.join(d.evidenceDir, 'r1.started.json')), false);
        assert.equal(admitRun(d.evidenceDir).admitted, true, 'a refused run leaves nothing to recover');
    });
    // Sam, 14 Nov: the time boundary. Work that fits on its own is refused when work plus the cleanup reserve does not.
    it('stops: work that fits the deadline alone is refused when work plus the cleanup reserve does not', async () => {
        const { caseWorstCaseMs } = require('../../harness/bundle/harness/campaign-core.cjs');
        const work = caseWorstCaseMs(campaignPlan(['J6']), campaignPlan(['J6']).cases.find((c) => c.id === 'AHT-11'));
        const reserve = cleanupReserve('J6').seconds * 1000;
        const tight = new Date(NOW + work + reserve - 1000).toISOString();
        assert.ok(work < reserve, 'the case\'s own worst case fits; only the reserve does not');
        const d = dirs();
        const { wire, calls, outcome } = await nightlyRun(d, 'r1', { deadlineAt: tight });
        assert.deepEqual(wire, []);
        assert.equal(calls.length, 0, 'not even the harness admission ran');
        assert.equal(outcome.admitted, false);
        assert.equal(fs.existsSync(path.join(d.evidenceDir, 'r1.started.json')), false);
        const enough = await nightlyRun(dirs(), 'r1', { deadlineAt: new Date(NOW + work + reserve + 1000).toISOString() });
        assert.equal(enough.outcome.admitted, true);
        assert.equal(enough.outcome.legs.J6.outcome, 'PASS');
    });
    it('stops: a run naming J2 (no reviewed checkout cleanup) is refused, even beside a runnable leg', async () => {
        for (const legs of [['J2'], ['J6', 'J2']]) {
            const d = dirs();
            const { wire, calls, outcome } = await nightlyRun(d, 'r1', { legs });
            assert.deepEqual(wire, [], legs.join('+'));
            assert.equal(calls.length, 0, legs.join('+'));
            assert.equal(outcome.admitted, false, legs.join('+'));
        }
    });
    it('stops: a leg past its allocation is FAIL and sends no more ordinary work, but its cleanup still runs and verifies', async () => {
        const d = dirs();
        const { wire, outcome } = await nightlyRun(d, 'r1', { starts: 6, coaching: 2 });
        assert.equal(wire.filter((w) => w === 'starts').length, 4, 'the 5th and 6th Start presses never left');
        assert.equal(wire.filter((w) => w === 'coaching').length, 0, 'after the overrun no ordinary work of any kind leaves');
        assert.deepEqual(wire.slice(-2), ['cleanup:delete-account', 'cleanup:residue-query']);
        assert.equal(outcome.legs.J6.outcome, 'FAIL');
        assert.match(outcome.legs.J6.reason, /asked for more than its frozen/);
        assert.equal(outcome.cleanup.result, 'complete', 'the overrun never reaches the protected cleanup reserve');
        assert.equal(outcome.run.scope.outcome, 'FAIL');
    });
    it('verifies cleanup: complete evidence admits the next run', async () => {
        const d = dirs();
        await nightlyRun(d, 'r1');
        const next = await nightlyRun(d, 'r2');
        assert.equal(next.outcome.admitted, true);
        assert.equal(next.outcome.legs.J6.outcome, 'PASS');
    });
    it('verifies cleanup: a leftover account, a non-zero residue, or a missing residue check refuses the next run', async () => {
        for (const [label, scenario, reason] of [
            ['a leftover account', { left: [{ kind: 'account', ref: 'acct-unit-J6' }] }, 'left behind'],
            ['a residue query that found one', { residue: 1 }, 'found 1'],
            ['no residue check', { skipVerify: true }, 'no residue verification'],
            // Sam, 14 Nov: tied to what the runner created, so an omitted resource can't look clean.
            ['a teardown report that omits the created account', { omitSteps: true }, 'created account acct-unit-AHT-11 has no completed cleanup step'],
            ['"nothing created" after the runner created an account', { omitSteps: true, claimNothingCreated: true }, 'the runner recorded creating 1 resource'],
            ['a created feedback fence the residue check never queried', { createFence: true }, 'no residue query for feedback-fence'],
        ]) {
            const d = dirs();
            const first = await nightlyRun(d, 'r1', scenario);
            assert.equal(first.outcome.cleanup.result, 'incomplete', label);
            assert.ok(first.outcome.cleanup.reasons.J6.some((r) => r.includes(reason)), `${label}: ${JSON.stringify(first.outcome.cleanup.reasons)}`);
            const next = await nightlyRun(d, 'r2');
            assert.equal(next.outcome.admitted, false, label);
            assert.deepEqual(next.wire, [], `${label}: the refused run sent nothing`);
            assert.equal(next.calls.length, 0, label);
        }
    });
    it('verifies cleanup: a journal write cut short mid-run holds the leg, marks cleanup incomplete and refuses the next run', async () => {
        const d = dirs();
        const first = await nightlyRun(d, 'r1', { tearJournal: true });
        assert.equal(first.outcome.journalTorn, 1);
        assert.equal(first.outcome.legs.J6.outcome, 'HOLD', 'a torn journal can hide an overrun: never PASS');
        assert.equal(first.outcome.cleanup.result, 'incomplete');
        assert.ok(first.outcome.cleanup.reasons.J6.some((r) => r.includes('cut short')), JSON.stringify(first.outcome.cleanup.reasons));
        assert.equal((await nightlyRun(d, 'r2')).outcome.admitted, false);
    });
    it('a run killed before its evidence is written refuses the next run', async () => {
        const d = dirs();
        const runDir = d.runDir('r1');
        const raw = fakeIo({ starts: 4, coaching: 2, runDir }, []);
        const { io } = nightlyAdapter(raw, { runDir, evidenceDir: d.evidenceDir, runId: 'r1', selected: ['J6'], satisfiedGates: [] });
        await io.admit(campaignPlan(['J6']));
        // killed here: save never runs
        assert.equal(admitRun(d.evidenceDir).admitted, false);
        assert.equal((await nightlyRun(d, 'r2')).outcome.admitted, false);
    });
    // Codex P1 on a09d4da8: runCampaign saves after every case; cleanup evidence must be published once, after them all.
    it('a two-case journey (J4) writes no evidence at any checkpoint save, and a later case\'s leftover still counts', async () => {
        const ok = await nightlyRun(dirs(), 'r1', { legs: ['J4.a', 'J4.b'] });
        assert.deepEqual(ok.calls.filter((c) => c.startsWith('run:')), ['run:AHT-05', 'run:AHT-06']);
        assert.ok(ok.evidenceAtSave.length >= 3, `saves: ${ok.evidenceAtSave}`);
        assert.ok(ok.evidenceAtSave.slice(0, -1).every((x) => x === false), `no checkpoint save saw evidence: ${ok.evidenceAtSave}`);
        assert.equal(ok.evidenceAtSave.at(-1), true, 'the final save (finish) comes after the evidence');
        assert.equal(ok.outcome.cleanup.result, 'complete');
        const d = dirs();
        const later = await nightlyRun(d, 'r1', { legs: ['J4.a', 'J4.b'], leftFor: { 'AHT-06': [{ kind: 'account', ref: 'acct-unit-AHT-06' }] } });
        assert.equal(later.outcome.cleanup.result, 'incomplete', 'the second case\'s leftover is in the journey\'s evidence');
        assert.deepEqual(later.outcome.cleanup.incompleteJourneys, ['J4']);
        assert.equal((await nightlyRun(d, 'r2', { legs: ['J4.a', 'J4.b'] })).outcome.admitted, false);
    });
    // Codex P2 on 01607310: a journal torn after a leg recorded PASS must reach that leg's final verdict.
    it('a journal torn after the leg recorded PASS (at the campaign-end identity read) turns the final PASS into HOLD', async () => {
        const { outcome, report } = await nightlyRun(dirs(), 'r1', { tearJournalAt: 'campaign-end' });
        assert.equal(outcome.journalTorn, 1);
        assert.equal(outcome.legs.J6.outcome, 'HOLD', outcome.legs.J6.reason);
        assert.match(outcome.legs.J6.reason, /cut short \(found at the end of the run\)/);
        assert.notEqual(outcome.run.scope.outcome, 'PASS');
        assert.equal(report.nightly.legs.J6.outcome, 'HOLD');
        assert.equal(outcome.cleanup.result, 'incomplete');
    });
    // Codex P2 on 2ba59540: one case's residue query must not stand in for another case's missing proof.
    it('validates each case\'s cleanup proof on its own: J4 with an empty check in its second case stays incomplete', async () => {
        const d = dirs();
        const run = await nightlyRun(d, 'r1', { legs: ['J4.a', 'J4.b'], emptyQueriesFor: 'AHT-06' });
        assert.equal(run.outcome.cleanup.result, 'incomplete');
        assert.ok(run.outcome.cleanup.reasons.J4.some((r) => r.startsWith('AHT-06:') && r.includes('ran no query')), JSON.stringify(run.outcome.cleanup.reasons));
        assert.equal((await nightlyRun(d, 'r2', { legs: ['J4.a', 'J4.b'] })).outcome.admitted, false);
    });
    // Codex P2 on a09d4da8: a PASS the harness rejected afterwards must not stand in the nightly summary.
    it('a post-case identity mismatch, or an unverified campaign end, turns the leg\'s PASS into HOLD', async () => {
        for (const phase of ['after-AHT-11', 'campaign-end']) {
            const { outcome, report } = await nightlyRun(dirs(), 'r1', { identityMismatchAt: phase });
            assert.notEqual(report.result, 'PASS', phase);
            assert.equal(outcome.legs.J6.outcome, 'HOLD', `${phase}: ${outcome.legs.J6.reason}`);
            assert.match(outcome.legs.J6.reason, /the harness did not/, phase);
            assert.notEqual(outcome.run.scope.outcome, 'PASS', phase);
            assert.equal(report.nightly.legs.J6.outcome, 'HOLD', phase);
            assert.equal(report.nightly.interim, false, phase);
        }
    });
    // Codex P2 on 1d2bb043: the harness's own cap stop arrives as an execution signal, and the bridge must forward it.
    it('the harness\'s Start-press cap stop (start-press-budget NOT RUN + startPressCapExceeded) is FAIL through the bridge', async () => {
        const { outcome } = await nightlyRun(dirs(), 'r1', { harnessCapStop: true });
        assert.equal(outcome.legs.J6.outcome, 'FAIL');
        assert.equal(outcome.run.scope.outcome, 'FAIL');
    });
    // Codex P2 on f01e9768: a case that throws after overrunning must not hide the overrun.
    it('a case that throws still records its legs: an established overrun is FAIL, otherwise HOLD, never PASS', async () => {
        const overran = await nightlyRun(dirs(), 'r1', { starts: 5, throwAfterSends: true });
        assert.equal(overran.outcome.legs.J6.outcome, 'FAIL');
        assert.match(overran.outcome.legs.J6.reason, /asked for more than its frozen starts/);
        assert.equal(overran.outcome.run.scope.outcome, 'FAIL');
        const threw = await nightlyRun(dirs(), 'r1', { throwAfterSends: true });
        assert.equal(threw.outcome.legs.J6.outcome, 'HOLD');
        assert.match(threw.outcome.legs.J6.reason, /the case threw before reporting its rows/);
        assert.notEqual(threw.outcome.run.scope.outcome, 'PASS');
        assert.equal(threw.outcome.cleanup.result, 'incomplete', 'a case that threw reported no cleanup, so nothing is proven');
    });
    // Codex P1 on 8641c4ec: a raw Playwright error can carry form values or request details; only the harness's closed
    // safeReason() text may reach the verdict ledger and the report.
    it('a case that throws a raw error stores only the sanitized reason: no form value or token reaches the verdicts or report', async () => {
        const secret = 'pw-unit-Secret-9f3c';
        const raw = `locator.fill: Timeout 5000ms exceeded.\nCall log:\n  - fill("${secret}") Authorization: Bearer tok-unit-abc`;
        const run = await nightlyRun(dirs(), 'r1', { throwAfterSends: true, throwMessage: raw });
        assert.equal(run.outcome.legs.J6.outcome, 'HOLD');
        assert.match(run.outcome.legs.J6.reason, /the case threw before reporting its rows: Error details withheld/);
        const everything = JSON.stringify(run);
        assert.equal(everything.includes(secret), false, 'the form value was stored');
        assert.equal(everything.includes('tok-unit-abc'), false, 'the token was stored');
        assert.equal(everything.includes('Call log'), false, 'the raw Playwright call log was stored');
        // A closed harness-authored message is kept as written.
        const closed = await nightlyRun(dirs(), 'r1', { throwAfterSends: true, throwMessage: 'BLOCKED_SETUP: unit closed message' });
        assert.match(closed.outcome.legs.J6.reason, /BLOCKED_SETUP: unit closed message/);
    });
    it('the cleanup reserve is the journey\'s own and is fixed before the run', async () => {
        const d = dirs();
        await nightlyRun(d, 'r1');
        const plan = JSON.parse(fs.readFileSync(path.join(d.runDir('r1'), fs.readdirSync(d.runDir('r1')).find((n) => n.includes('plan'))), 'utf8'));
        assert.deepEqual(plan.cleanup?.J6 ?? plan.plan?.cleanup?.J6, { requests: cleanupReserve('J6').requests, seconds: cleanupReserve('J6').seconds });
    });
    it('combines a journey\'s cleanup across cases: any case with no verification leaves the journey unverified', () => {
        const z = (n) => ({ steps: [{ kind: 'account', ref: `a${n}`, action: 'delete', outcome: 'done' }], left: [], verification: { kind: 'zero-residue', queries: [{ kind: 'account', scope: `s${n}`, count: 0 }] } });
        assert.equal(combineCleanup([z(1), z(2)]).verification.queries.length, 2);
        assert.equal(combineCleanup([z(1), { steps: [], left: [] }]).verification, undefined);
        assert.equal(combineCleanup([]).verification, undefined);
        assert.deepEqual(combineCleanup([{ steps: [], left: [], verification: { kind: 'nothing-created' } }]).verification, { kind: 'nothing-created' });
    });
});

// Sam, 15 Nov (#1867): an account-create request is reserved and recorded durably before it can leave, and an unanswered one
// blocks admission until THAT account is proven gone after the request could no longer complete. Real bridge route
// (`nightly.createAccount`), real budget journal and evidence directory, fake transport.
describe('nightly runner bridge: the guarded account-create route', () => {
    const { recordAttemptRecovery, recordRecovery } = require('../cleanup-evidence.cjs');
    const guarded = (over = {}) => ({ transport: 'ok', transportCalls: [], results: [], ...over });
    const attemptStem = (d, runId) => fs.readdirSync(d.evidenceDir).find((n) => n.startsWith(`${runId}.attempt.`) && n.endsWith('.sent.json'));
    const sentOf = (d, runId) => JSON.parse(fs.readFileSync(path.join(d.evidenceDir, attemptStem(d, runId)), 'utf8'));
    const answeredPath = (d, runId) => path.join(d.evidenceDir, attemptStem(d, runId).replace('.sent.json', '.answered.json'));
    it('reserved, then recorded durably, then sent; a validated created result with complete cleanup readmits', async () => {
        const d = dirs();
        const create = guarded();
        const { wire, outcome } = await nightlyRun(d, 'g1', { create });
        assert.equal(create.transportCalls.length, 1);
        assert.equal(create.transportCalls[0].attemptRecordedBeforeSend, true, 'the attempt was on disk before the transport was called');
        assert.equal(create.transportCalls[0].signalIsAbortSignal, true, 'the transport is held to a deadline');
        assert.equal(create.transportCalls[0].token.kind, 'signups', 'the send carries its granted signups reservation');
        assert.equal(create.results[0].answered, true);
        assert.equal(wire[0], 'create:account');
        assert.equal(sentOf(d, 'g1').lookupRef, 'acct-unit-AHT-11');
        const answered = JSON.parse(fs.readFileSync(answeredPath(d, 'g1'), 'utf8'));
        assert.equal(answered.result.outcome, 'created');
        assert.equal(answered.result.beforeAbort, true);
        const journal = fs.readFileSync(path.join(d.runDir('g1'), 'budget-journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.equal(journal.filter((e) => e.t === 'grant' && e.kind === 'signups').length, 1);
        assert.equal(outcome.cleanup.result, 'complete');
        assert.equal(admitRun(d.evidenceDir).admitted, true);
    });
    it('a second create on the same leg is past its frozen allocation: refused, and the transport is never called', async () => {
        const d = dirs();
        const create = guarded({ times: 2 });
        await nightlyRun(d, 'g2', { create });
        assert.equal(create.transportCalls.length, 1);
        assert.equal(create.results[1].sent, false);
        assert.match(create.results[1].reason, /signups allocation of 1/);
    });
    it('a sibling leg that reuses its journey\'s account has no sign-up to reserve', () => {
        const { planRunBudget } = require('../run-budget.cjs');
        const b = planRunBudget({ satisfiedGates: new Set(), selected: ['J1.a', 'J1.b'] });
        assert.equal(b.allocationOf('J1.a').signups, 1);
        assert.equal(b.allocationOf('J1.b').signups, 0);
        assert.equal(b.reserve('J1.b', 'signups').granted, false);
    });
    it('failed persistence: the attempt cannot be recorded, so nothing is sent (zero transport calls)', async () => {
        const d = dirs();
        const create = guarded({ unwritableEvidence: true });
        await nightlyRun(d, 'g3', { create });
        assert.equal(create.transportCalls.length, 0);
        assert.equal(create.results[0].sent, false);
        assert.match(create.results[0].reason, /could not be recorded, so nothing was sent/);
    });
    it('restart after send, before the response: the next run is refused, and a bare run recovery marker does not reopen it', async () => {
        const d = dirs();
        const create = guarded({ transport: 'lost' });
        await nightlyRun(d, 'g4', { create }).catch(() => undefined);
        assert.equal(create.transportCalls.length, 1);
        assert.equal(fs.existsSync(answeredPath(d, 'g4')), false, 'no terminal result');
        const first = admitRun(d.evidenceDir);
        assert.equal(first.admitted, false);
        assert.ok(first.blocking.some((b) => /has no terminal result; recover that exact account first/.test(b)));
        recordRecovery(d.evidenceDir, 'g4', 'unit-bare-run-recovery');
        assert.equal(admitRun(d.evidenceDir).admitted, false, 'a run-level marker never clears an unresolved create');
    });
    it('LATE callback after the abort: the result is not an answer; the attempt stays unresolved and admission blocked', async () => {
        const d = dirs();
        const create = guarded({ transport: 'late' });
        await nightlyRun(d, 'g6', { create, createDeadlineMs: 20 });
        assert.equal(create.results[0].sent, true);
        assert.equal(create.results[0].answered, false);
        assert.match(create.results[0].reason, /before the client aborted/);
        assert.equal(fs.existsSync(answeredPath(d, 'g6')), false);
        assert.equal(admitRun(d.evidenceDir).admitted, false);
    });
    it('INVALID answer evidence: an ambiguous result is not an answer, and a hand-written answered record is refused on read', async () => {
        const d = dirs();
        const create = guarded({ transport: 'ambiguous' });
        await nightlyRun(d, 'g7', { create });
        assert.equal(create.results[0].answered, false);
        assert.match(create.results[0].reason, /not a terminal outcome/);
        fs.writeFileSync(answeredPath(d, 'g7'), JSON.stringify({ runId: 'g7', result: { outcome: 'refused', status: 422 } }));
        const forged = admitRun(d.evidenceDir);
        assert.equal(forged.admitted, false);
        assert.ok(forged.blocking.some((b) => /answer evidence not valid \(the result is not bound to this attempt/.test(b)));
    });
    it('a validated refused result needs no account cleanup: the attempt clears even though nothing was created', async () => {
        const d = dirs();
        await nightlyRun(d, 'g8', { create: guarded({ transport: 'refused' }) });
        assert.equal(JSON.parse(fs.readFileSync(answeredPath(d, 'g8'), 'utf8')).result.outcome, 'refused');
        assert.equal(admitRun(d.evidenceDir).blocking.some((b) => b.includes('.attempt.')), false);
    });
    it('recovery: no documented server deadline, so a lookup alone never readmits; an authoritative terminal result must be valid and complete', async () => {
        const d = dirs();
        await nightlyRun(d, 'g5', { create: guarded({ transport: 'lost' }) }).catch(() => undefined);
        recordRecovery(d.evidenceDir, 'g5', 'unit-run-recovery');
        const sent = sentOf(d, 'g5');
        const after = (ms) => new Date(Date.parse(sent.recordedAt) + ms).toISOString();
        const residue = (over = {}) => ({ lookupRef: sent.lookupRef, observedAt: after(1), queries: [{ kind: 'account', scope: sent.lookupRef, count: 0 }],
            residueChecks: 23, residueNonZero: 0, ...over });
        const terminal = (over = {}) => ({ attemptId: sent.attemptId, lookupRef: sent.lookupRef, outcome: 'created', accountRef: 'acct-server-unit',
            receivedAt: after(1), beforeAbort: true, ...over });
        const tryRecover = (proof, opts) => recordAttemptRecovery(d.evidenceDir, 'g5', sent.attemptId, proof, opts);
        // No documented server-enforced deadline (production): a lookup-only proof is refused however late it is.
        assert.throws(() => tryRecover({ kind: 'after-server-deadline', residue: residue({ observedAt: after(24 * 3600_000) }) }), /no server-enforced deadline is documented/);
        // A bare or unknown proof, a wrong account, an invalid terminal result.
        assert.throws(() => tryRecover({ lookupRef: sent.lookupRef }), /neither an authoritative terminal result/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal({ lookupRef: 'acct-other' }) }), /not bound to this attempt/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal({ beforeAbort: false }) }), /may still complete/);
        // A created terminal result also needs complete zero residue for that account: missing, incomplete, future, nonzero.
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal() }), /no residue lookup/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal(), residue: residue({ residueChecks: 22 }) }), /incomplete/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal(), residue: residue({ observedAt: new Date(Date.now() + 3600_000).toISOString() }) }), /future time/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: terminal(), residue: residue({ queries: [{ kind: 'account', scope: sent.lookupRef, count: 1 }] }) }), /zero count/);
        // Codex P1 on 8641c4ec: a zero observed before the create was answered (a day earlier, or between the record and
        // the answer) cannot show the created account is gone.
        const answered = terminal({ receivedAt: after(3) });
        assert.throws(() => tryRecover({ kind: 'terminal', result: answered, residue: residue({ observedAt: after(-24 * 3600_000) }) }), /taken before the create was answered/);
        assert.throws(() => tryRecover({ kind: 'terminal', result: answered, residue: residue({ observedAt: after(2) }) }), /taken before the create was answered/);
        assert.equal(admitRun(d.evidenceDir).admitted, false, 'every refused proof left admission closed');
        tryRecover({ kind: 'terminal', result: terminal(), residue: residue() });
        assert.equal(admitRun(d.evidenceDir).admitted, true, 'an authoritative created result plus complete zero residue readmits');
    });
    it('DELAYED create after a zero lookup: with a documented server deadline, a lookup before it is refused; after it, accepted', async () => {
        const d = dirs();
        await nightlyRun(d, 'g9', { create: guarded({ transport: 'lost' }) }).catch(() => undefined);
        recordRecovery(d.evidenceDir, 'g9', 'unit-run-recovery');
        const sent = sentOf(d, 'g9');
        const deadline = { ms: 600_000, source: 'unit-test documented server deadline (not production)' };
        const at = (ms) => new Date(Date.parse(sent.recordedAt) + ms).toISOString();
        const residue = (observedAt) => ({ lookupRef: sent.lookupRef, observedAt, queries: [{ kind: 'account', scope: sent.lookupRef, count: 0 }], residueChecks: 23, residueNonZero: 0 });
        const opts = { serverDeadline: deadline, now: Date.parse(sent.recordedAt) + 3600_000 };
        assert.throws(() => recordAttemptRecovery(d.evidenceDir, 'g9', sent.attemptId, { kind: 'after-server-deadline', residue: residue(at(599_999)) }, opts),
            /before the server-enforced deadline, so a delayed create could still land/);
        recordAttemptRecovery(d.evidenceDir, 'g9', sent.attemptId, { kind: 'after-server-deadline', residue: residue(at(600_000)) }, opts);
        assert.equal(admitRun(d.evidenceDir, opts).admitted, true, 'after the documented deadline, a complete zero readmits');
        assert.equal(admitRun(d.evidenceDir).admitted, false, 'without a documented deadline (production), the same record stays blocked');
    });
});

// Sam, 16 Nov: the run-owned account a journey reserves. ONE create per journey, held from the durable records so a restart
// can't send another; a lost reply is resolved only by FINDING the account under its reservation, which permits scoped cleanup
// (never a PASS); a zero lookup proves nothing and keeps admission closed across a restart.
describe('nightly runner bridge: one account create per journey reservation, across a restart', () => {
    const fresh = () => {
        delete require.cache[require.resolve('../cleanup-evidence.cjs')];
        return require('../cleanup-evidence.cjs');
    };
    const guarded = (over = {}) => ({ transport: 'ok', transportCalls: [], results: [], ...over });
    const attemptStem = (d, runId) => fs.readdirSync(d.evidenceDir).find((n) => n.startsWith(`${runId}.attempt.`) && n.endsWith('.sent.json'));
    const sentOf = (d, runId) => JSON.parse(fs.readFileSync(path.join(d.evidenceDir, attemptStem(d, runId)), 'utf8'));
    const lost = async (runId) => {
        const d = dirs();
        const create = guarded({ transport: 'lost' });
        const run = await nightlyRun(d, runId, { create }).catch((e) => ({ error: e }));
        return { d, create, run, sent: sentOf(d, runId) };
    };
    it('exactly one outbound create, with retries off at the client and the runner, even when its reply is lost', async () => {
        const { create, run } = await lost('r1');
        assert.equal(create.transportCalls.length, 1, 'one outbound create');
        assert.equal(create.transportCalls[0].retries, 0, 'the client is told not to retry');
        assert.equal(run.error, undefined, 'the campaign returns its outcome');
        assert.equal(run.outcome.legs.J6.outcome, 'HOLD', 'a lost reply holds its leg, never PASS');
    });
    it('CONTROL: after a restart, a second create for the same journey is refused from the durable record, under any reference', async () => {
        const { d, sent } = await lost('r2');
        const ev = fresh();
        for (const lookupRef of [sent.lookupRef, 'acct-unit-other'])
            assert.throws(() => ev.recordCreateAttempt(d.evidenceDir, 'r2', { attemptId: `J6-retry-${lookupRef.length}`, leg: 'J6', lookupRef, transportDeadlineMs: 1000 }),
                /already sent its one account create/);
        assert.equal(fs.readdirSync(d.evidenceDir).filter((n) => n.startsWith('r2.attempt.') && n.endsWith('.sent.json')).length, 1);
    });
    // Codex P2 on 9474d231: two workers for different legs of one journey can both read "no earlier attempt" before either
    // writes. The journey's create slot is claimed atomically, so the loser is refused before anything is sent.
    it('CONTROL: a journey whose create slot another worker already claimed refuses a second create, even with no attempt record yet', async () => {
        const { d } = await lost('r8');
        const ev = fresh();
        // The other worker won the claim for J3 and has not yet written its attempt (the race window).
        fs.writeFileSync(path.join(d.evidenceDir, 'r8.create-claim.J3.json'), JSON.stringify({ runId: 'r8', journey: 'J3', attemptId: 'J3.a-1', leg: 'J3.a' }));
        assert.throws(() => ev.recordCreateAttempt(d.evidenceDir, 'r8', { attemptId: 'J3.b-1', leg: 'J3.b', lookupRef: 'acct-unit-j3b', transportDeadlineMs: 1000 }),
            /already claimed its one account create/);
        assert.equal(fs.readdirSync(d.evidenceDir).filter((n) => n.startsWith('r8.attempt.J3')).length, 0, 'the loser recorded nothing, so it sent nothing');
    });
    it('CONTROL: two worker processes racing to create for J3.a and J3.b: exactly one attempt is recorded', async () => {
        const { d } = await lost('r10');
        const { spawn } = require('node:child_process');
        const go = path.join(d.evidenceDir, 'go');
        const worker = (leg) => new Promise((resolve) => {
            const code = `const fs=require('fs');const ev=require(${JSON.stringify(path.join(__dirname, '..', 'cleanup-evidence.cjs'))});`
                + `while(!fs.existsSync(${JSON.stringify(go)})){}`
                + `try{ev.recordCreateAttempt(${JSON.stringify(d.evidenceDir)},'r10',{attemptId:'${leg}-1',leg:'${leg}',lookupRef:'acct-unit-${leg.replace('.', '')}',transportDeadlineMs:1000});process.stdout.write('ok')}`
                + `catch(e){process.stdout.write('refused:'+e.message)}`;
            const child = spawn(process.execPath, ['-e', code]);
            let out = '';
            child.stdout.on('data', (b) => { out += b; });
            child.on('close', () => resolve(out));
        });
        const both = Promise.all([worker('J3.a'), worker('J3.b')]);
        fs.writeFileSync(go, '');
        const results = await both;
        assert.equal(results.filter((r) => r === 'ok').length, 1, `exactly one worker records the create: ${results.join(' | ')}`);
        assert.equal(results.filter((r) => /already (claimed|sent) its one account create/.test(r)).length, 1, results.join(' | '));
        assert.equal(fs.readdirSync(d.evidenceDir).filter((n) => n.startsWith('r10.attempt.J3') && n.endsWith('.sent.json')).length, 1);
    });
    it('CONTROL: a lost reply plus a ZERO lookup still blocks after a restart; absence proves nothing', async () => {
        const { d, sent } = await lost('r3');
        const ev = fresh();
        const zero = { lookupRef: sent.lookupRef, lookup: 'zero', observedAt: new Date(Date.parse(sent.recordedAt) + 1000).toISOString() };
        assert.throws(() => ev.recordAttemptLanded(d.evidenceDir, 'r3', sent.attemptId, zero), /absence proves nothing/);
        const again = fresh().admitRun(d.evidenceDir);
        assert.equal(again.admitted, false);
        assert.ok(again.blocking.some((b) => /has no terminal result/.test(b)));
    });
    it('a matching run-owned account found under the reservation permits scoped cleanup only: still blocked, never a PASS', async () => {
        const { d, sent, run } = await lost('r4');
        const ev = fresh();
        const at = (ms) => new Date(Date.parse(sent.recordedAt) + ms).toISOString();
        const found = { lookupRef: sent.lookupRef, lookup: 'one', accountRef: 'acct-server-unit', observedAt: at(1000) };
        // Not the reservation's account, an unreadable or ambiguous lookup, or no server reference: nothing is permitted.
        assert.throws(() => ev.recordAttemptLanded(d.evidenceDir, 'r4', sent.attemptId, { ...found, lookupRef: 'acct-other' }), /another account/);
        for (const lookup of ['unreadable', 'ambiguous', 'not_run_owned'])
            assert.throws(() => ev.recordAttemptLanded(d.evidenceDir, 'r4', sent.attemptId, { ...found, lookup }), /not established/);
        assert.throws(() => ev.recordAttemptLanded(d.evidenceDir, 'r4', sent.attemptId, { ...found, accountRef: undefined }), /no server account reference/);
        ev.recordAttemptLanded(d.evidenceDir, 'r4', sent.attemptId, found);
        const blocked = fresh().admitRun(d.evidenceDir);
        assert.equal(blocked.admitted, false, 'found is permission to clean, not a clearance');
        assert.ok(blocked.blocking.some((b) => /scoped cleanup is permitted/.test(b)));
        assert.equal(run.outcome.legs.J6.outcome, 'HOLD', 'finding the account never turns the leg into a PASS');
        // Cleared only by a complete zero-residue lookup for that account, taken after it was found.
        ev.recordRecovery(d.evidenceDir, 'r4', 'unit-run-recovery');
        const landedAt = JSON.parse(fs.readFileSync(path.join(d.evidenceDir, attemptStem(d, 'r4').replace('.sent.json', '.landed.json')), 'utf8')).landedAt;
        const residue = (observedAt, over = {}) => ({ lookupRef: sent.lookupRef, observedAt, queries: [{ kind: 'account', scope: sent.lookupRef, count: 0 }], residueChecks: 23, residueNonZero: 0, ...over });
        const before = new Date(Date.parse(landedAt) - 1).toISOString();
        assert.throws(() => ev.recordAttemptRecovery(d.evidenceDir, 'r4', sent.attemptId, { kind: 'landed-and-cleaned', residue: residue(before) }), /before the account was found/);
        assert.throws(() => ev.recordAttemptRecovery(d.evidenceDir, 'r4', sent.attemptId, { kind: 'landed-and-cleaned', residue: residue(landedAt, { residueChecks: 22 }) }), /incomplete/);
        ev.recordAttemptRecovery(d.evidenceDir, 'r4', sent.attemptId, { kind: 'landed-and-cleaned', residue: residue(landedAt) });
        assert.equal(fresh().admitRun(d.evidenceDir).admitted, true, 'found, scoped-deleted and proven gone readmits');
    });
    it('CONTROL: a landed-and-cleaned proof without the landed record is refused', async () => {
        const { d, sent } = await lost('r5');
        const ev = fresh();
        ev.recordRecovery(d.evidenceDir, 'r5', 'unit-run-recovery');
        const residue = { lookupRef: sent.lookupRef, observedAt: new Date().toISOString(), queries: [{ kind: 'account', scope: sent.lookupRef, count: 0 }], residueChecks: 23, residueNonZero: 0 };
        assert.throws(() => ev.recordAttemptRecovery(d.evidenceDir, 'r5', sent.attemptId, { kind: 'landed-and-cleaned', residue }), /no landed record/);
        assert.equal(fresh().admitRun(d.evidenceDir).admitted, false);
    });
});

// Sam, 16 Nov: the new runner's ONLY signup path is the nightly-owned wrapper: the exact reservation email is fixed, the attempt
// is recorded through the guarded route, and only then is the factory called once with that email. This proves the runner
// submits once, not that the network delivers once.
describe('nightly runner bridge: the guarded signup wrapper around the factory', () => {
    const { guardedSignup } = require('../guarded-signup.cjs');
    const g = (runId, over = {}) => ({ runId, clicks: [], results: [], ...over });
    it('a successful record precedes the one click, with the exact reservation email', async () => {
        const d = dirs();
        const guarded = g('7001');
        await nightlyRun(d, '7001', { guarded });
        assert.equal(guarded.clicks.length, 1);
        assert.equal(guarded.clicks[0].attemptRecordedBeforeClick, true, 'the attempt was on disk before the factory clicked');
        assert.equal(guarded.clicks[0].email, 'rwt-journey-j6-7001-1@example.com');
        assert.equal(guarded.results[0].created, true);
        const sent = fs.readdirSync(d.evidenceDir).filter((n) => n.startsWith('7001.attempt.') && n.endsWith('.sent.json'));
        assert.equal(sent.length, 1);
        assert.equal(JSON.parse(fs.readFileSync(path.join(d.evidenceDir, sent[0]), 'utf8')).lookupRef, 'rwt-journey-j6-7001-1');
    });
    it('CONTROL: a failed record write means no click', async () => {
        const d = dirs();
        const guarded = g('7002', { unwritableEvidence: true });
        await nightlyRun(d, '7002', { guarded });
        assert.equal(guarded.clicks.length, 0);
        assert.equal(guarded.results[0].created, false);
        assert.match(guarded.results[0].reason, /could not be recorded, so nothing was sent/);
    });
    it('CONTROL: a second signup in the run clicks nothing', async () => {
        const d = dirs();
        const guarded = g('7003', { times: 2 });
        await nightlyRun(d, '7003', { guarded });
        assert.equal(guarded.clicks.length, 1);
        assert.equal(guarded.results[1].created, false);
    });
    it('CONTROL: after a lost reply and a restart, a retry for the journey clicks nothing', async () => {
        const d = dirs();
        const guarded = g('7004', { factory: 'lost' });
        await nightlyRun(d, '7004', { guarded });
        assert.equal(guarded.clicks.length, 1);
        assert.ok(guarded.results[0].threw, 'the lost reply propagates; the attempt stays unresolved');
        // Restart: a fresh module reading the same evidence; the bridge's durable record refuses the journey's second create.
        delete require.cache[require.resolve('../cleanup-evidence.cjs')];
        const ev = require('../cleanup-evidence.cjs');
        let clicked = 0;
        const restarted = guardedSignup({ prefix: 'rwt-journey-', runId: '7004', runAttempt: '1', domain: 'example.com', configuredDomain: 'example.com',
            createAccount: async (leg, lookupRef, send) => {
                try {
                    ev.recordCreateAttempt(d.evidenceDir, '7004', { attemptId: `${leg}-restart`, leg, lookupRef, transportDeadlineMs: 1000 });
                }
                catch (e) {
                    return { sent: false, reason: e.message };
                }
                return { sent: true, answered: true, value: await send({ token: null, signal: new AbortController().signal, retries: 0 }) };
            },
            factory: async () => { clicked += 1; return { uid: 'x' }; } });
        const again = await restarted('fake-page', 'J6');
        assert.equal(clicked, 0, 'no click after the restart');
        assert.equal(again.created, false);
        assert.match(again.reason, /already sent its one account create/);
        assert.equal(ev.admitRun(d.evidenceDir).admitted, false, 'the lost reply still blocks admission');
    });
    it('CONTROL: the guard is required, the domain must be the configured one, and a route that allows retries is refused', async () => {
        const base = { prefix: 'rwt-journey-', runId: '7005', runAttempt: '1', domain: 'example.com', configuredDomain: 'example.com', factory: async () => ({ uid: 'x' }) };
        assert.throws(() => guardedSignup({ ...base, createAccount: undefined }), /no unguarded signup path/);
        assert.throws(() => guardedSignup({ ...base, createAccount: async () => ({}), configuredDomain: 'other.test' }), /not fixed to the configured test domain/);
        assert.throws(() => guardedSignup({ ...base, createAccount: async () => ({}), domain: 'nodot' }), /not fixed/);
        let clicked = 0;
        const sloppy = guardedSignup({ ...base, factory: async () => { clicked += 1; return { uid: 'x' }; },
            createAccount: async (_leg, _ref, send) => ({ sent: true, answered: true, value: await send({ retries: 3 }) }) });
        await assert.rejects(sloppy('p', 'J8.a'), /must forbid retries/);
        assert.equal(clicked, 0);
    });
});

// Sam, 16 Nov: the complete exact-email lookup wired into guarded-signup recovery, proven at the integration entry point
// (`recoverUnansweredSignup`) after a real guarded signup through the bridge lost its reply. Fake admin client, no hosted auth.
describe('nightly runner bridge: recovering a lost guarded signup through the complete exact-email lookup', () => {
    const { recoverUnansweredSignup } = require('../signup-recovery.cjs');
    const ev = () => { delete require.cache[require.resolve('../cleanup-evidence.cjs')]; return require('../cleanup-evidence.cjs'); };
    const lostSignup = async (runId) => {
        const d = dirs();
        await nightlyRun(d, runId, { guarded: { runId, clicks: [], results: [], factory: 'lost' } });
        const sentName = fs.readdirSync(d.evidenceDir).find((n) => n.startsWith(`${runId}.attempt.`) && n.endsWith('.sent.json'));
        const attemptId = sentName.slice(`${runId}.attempt.`.length, -'.sent.json'.length);
        return { d, attemptId, email: `rwt-journey-j6-${runId}-1@example.com` };
    };
    /** A fake `listUsers`: `users` in pages of `perPage`, optionally failing, always full (truncated), or with a bad total. */
    const fakeList = (users, { error = false, alwaysFull = false } = {}) => async ({ page, perPage }) => {
        if (error) return { data: { users: [] }, error: { message: 'boom' } };
        if (alwaysFull) return { data: { users: Array.from({ length: perPage }, (_, i) => ({ id: `id-${page}-${i}`, email: `x-${page}-${i}@example.com` })) }, error: null };
        return { data: { users: users.slice((page - 1) * perPage, page * perPage), total: users.length }, error: null };
    };
    const recover = (s, listUsers) => recoverUnansweredSignup({ evidenceDir: s.d.evidenceDir, runId: s.runId, attemptId: s.attemptId,
        listUsers, domain: 'example.com', configuredDomain: 'example.com', runOwnedPrefix: 'rwt-journey-' });
    for (const [name, list] of [
        ['a failed listing', (s) => fakeList([], { error: true })],
        ['an incomplete (truncated) listing', (s) => fakeList([], { alwaysFull: true })],
        ['a matching user without an id', (s) => fakeList([{ id: '', email: s.email }])],
        ['a complete zero after the lost reply', (s) => fakeList([{ id: 'other', email: 'someone@example.com' }])],
    ]) {
        it(`CONTROL: ${name} keeps admission closed and records nothing`, async () => {
            const runId = `${8000 + name.length}`;
            const s = { ...(await lostSignup(runId)), runId };
            const out = await recover(s, list(s));
            assert.equal(out.state, 'blocked');
            assert.equal(fs.readdirSync(s.d.evidenceDir).some((n) => n.endsWith('.landed.json')), false);
            const admit = ev().admitRun(s.d.evidenceDir);
            assert.equal(admit.admitted, false);
            assert.ok(admit.blocking.some((b) => /has no terminal result/.test(b)));
        });
    }
    it('one run-owned match is recorded as landed (scoped cleanup only, id never written); readmits only after a complete zero residue', async () => {
        const runId = '8100';
        const s = { ...(await lostSignup(runId)), runId };
        const out = await recover(s, fakeList([{ id: 'uid-secret-1', email: s.email.toUpperCase() }, { id: 'x', email: 'other@example.com' }]));
        assert.equal(out.state, 'landed');
        const landedName = fs.readdirSync(s.d.evidenceDir).find((n) => n.endsWith('.landed.json'));
        assert.ok(landedName);
        assert.equal(fs.readFileSync(path.join(s.d.evidenceDir, landedName), 'utf8').includes('uid-secret-1'), false, 'only a digest of the id is recorded');
        const blocked = ev().admitRun(s.d.evidenceDir);
        assert.equal(blocked.admitted, false);
        assert.ok(blocked.blocking.some((b) => /scoped cleanup is permitted/.test(b)));
        const e = ev();
        e.recordRecovery(s.d.evidenceDir, runId, 'unit-run-recovery');
        const sent = JSON.parse(fs.readFileSync(path.join(s.d.evidenceDir, landedName.replace('.landed.json', '.sent.json')), 'utf8'));
        const landedAt = JSON.parse(fs.readFileSync(path.join(s.d.evidenceDir, landedName), 'utf8')).landedAt;
        e.recordAttemptRecovery(s.d.evidenceDir, runId, s.attemptId, { kind: 'landed-and-cleaned', residue: { lookupRef: sent.lookupRef, observedAt: landedAt,
            queries: [{ kind: 'account', scope: sent.lookupRef, count: 0 }], residueChecks: 23, residueNonZero: 0 } });
        assert.equal(ev().admitRun(s.d.evidenceDir).admitted, true);
    });
    // Codex P2 on df64d30e: the domain is bound durably at send time; a domain configured differently later is refused.
    it('CONTROL: a signup sent under one domain is not recovered under a changed configured domain, nor without a recorded domain', async () => {
        const s = { ...(await lostSignup('8101')), runId: '8101' };
        const sent = JSON.parse(fs.readFileSync(path.join(s.d.evidenceDir, `8101.attempt.${s.attemptId}.sent.json`), 'utf8'));
        assert.equal(sent.emailDomain, 'example.com', 'the guarded signup records its fixed domain before sending');
        let calls = 0;
        const moved = `${sent.lookupRef}@changed.example.com`;
        const listUsers = async (q) => { calls += 1; return fakeList([{ id: 'unrelated', email: moved }])(q); };
        const out = await recoverUnansweredSignup({ evidenceDir: s.d.evidenceDir, runId: '8101', attemptId: s.attemptId, listUsers,
            domain: 'changed.example.com', configuredDomain: 'changed.example.com', runOwnedPrefix: 'rwt-journey-' });
        assert.equal(out.state, 'blocked');
        assert.match(out.reason, /domain changed since the signup was sent/);
        assert.equal(calls, 0, 'no listing under the changed domain');
        assert.equal(fs.readdirSync(s.d.evidenceDir).some((n) => n.endsWith('.landed.json')), false, 'the unrelated account was not recorded');
        assert.equal(ev().admitRun(s.d.evidenceDir).admitted, false);
        // An attempt recorded without a domain (not an email reservation) is never rebuilt into an email.
        const bare = dirs();
        await nightlyRun(bare, '8102', {}).catch(() => undefined);
        ev().recordCreateAttempt(bare.evidenceDir, '8102', { attemptId: 'J3.a-9', leg: 'J3.a', lookupRef: 'rwt-journey-j3-8102-1', transportDeadlineMs: 1000 });
        const none = await recoverUnansweredSignup({ evidenceDir: bare.evidenceDir, runId: '8102', attemptId: 'J3.a-9', listUsers,
            domain: 'example.com', configuredDomain: 'example.com', runOwnedPrefix: 'rwt-journey-' });
        assert.equal(none.state, 'blocked');
        assert.match(none.reason, /did not record the email domain/);
    });
    it('CONTROL: a domain that is not the configured one, or an attempt never recorded, is blocked before any lookup', async () => {
        let listed = 0;
        const counting = async () => { listed += 1; return { data: { users: [] }, error: null }; };
        const runId = '8200';
        const s = await lostSignup(runId);
        assert.equal((await recoverUnansweredSignup({ evidenceDir: s.d.evidenceDir, runId, attemptId: s.attemptId, listUsers: counting,
            domain: 'example.com', configuredDomain: 'other.test', runOwnedPrefix: 'rwt-journey-' })).state, 'blocked');
        assert.equal((await recoverUnansweredSignup({ evidenceDir: s.d.evidenceDir, runId, attemptId: 'J6-999', listUsers: counting,
            domain: 'example.com', configuredDomain: 'example.com', runOwnedPrefix: 'rwt-journey-' })).state, 'blocked');
        assert.equal(listed, 0);
    });
});

// Sam, 15 Dec: one run-bound create record and one residue audit PER supervised J4 leg (J4.a/AHT-05, J4.b/AHT-06), never one shared
// J4 record; exactly-once inside each leg; no cross-leg cleanup credit. Every other journey keeps one create per journey.
describe('nightly runner bridge: a create slot and residue audit per supervised J4 leg', () => {
    const ev = require('../cleanup-evidence.cjs');
    const claims = (d, runId) => fs.readdirSync(d.evidenceDir).filter((n) => n.startsWith(`${runId}.create-claim.`)).sort();
    it('a same-run J4.a + J4.b each create once under their own record and each pass their own audit', async () => {
        const d = dirs();
        const run = await nightlyRun(d, 'r1', { legs: ['J4.a', 'J4.b'] });
        assert.deepEqual(claims(d, 'r1'), ['r1.create-claim.J4.a.json', 'r1.create-claim.J4.b.json']);
        for (const leg of ['J4.a', 'J4.b']) {
            const rec = ev.journeyCreateRecord(d.evidenceDir, 'r1', leg);
            assert.equal(rec?.sent.leg, leg, leg);
            assert.equal(rec.answered?.result?.outcome, 'created', leg);
        }
        assert.equal(ev.journeyCreateRecord(d.evidenceDir, 'r1', 'J4'), null, 'no shared J4 record');
        assert.equal(run.outcome.cleanup.result, 'complete', JSON.stringify(run.outcome.cleanup.reasons));
    });
    it('CONTROL: a second create inside either J4 leg is refused from the durable record, under any reference', async () => {
        const d = dirs();
        await nightlyRun(d, 'r2', { legs: ['J4.a', 'J4.b'] });
        for (const leg of ['J4.a', 'J4.b'])
            for (const lookupRef of [`acct-unit-${leg === 'J4.a' ? 'AHT-05' : 'AHT-06'}`, 'acct-unit-other'])
                assert.throws(() => ev.recordCreateAttempt(d.evidenceDir, 'r2', { attemptId: `${leg}-again-${lookupRef.length}`, leg, lookupRef, transportDeadlineMs: 1000 }),
                    new RegExp(`${leg.replace('.', '\\.')} already sent its one account create`), leg);
        assert.equal(claims(d, 'r2').length, 2);
    });
    it('CONTROL: neither J4 leg can take cleanup credit from the other leg\'s account, in either direction', async () => {
        for (const scopeFor of [{ 'AHT-06': 'acct-unit-AHT-05' }, { 'AHT-05': 'acct-unit-AHT-06' }]) {
            const [crossed] = Object.keys(scopeFor);
            const run = await nightlyRun(dirs(), 'r3', { legs: ['J4.a', 'J4.b'], scopeFor });
            assert.equal(run.outcome.cleanup.result, 'incomplete', crossed);
            const reasons = run.outcome.cleanup.reasons.J4;
            assert.ok(reasons.some((r) => r.startsWith(`${crossed}: `) && /confirmed account scope/.test(r)), `${crossed}: ${reasons}`);
            assert.ok(reasons.every((r) => r.startsWith(`${crossed}: `)), `only the crossed case is unproven: ${reasons}`);
        }
    });
    it('CONTROL: every other journey still has one create slot (J3.a then J3.b refused)', async () => {
        const d = dirs();
        await nightlyRun(d, 'r4', { legs: ['J4.a'] });
        ev.recordCreateAttempt(d.evidenceDir, 'r4', { attemptId: 'J3.a-1', leg: 'J3.a', lookupRef: 'acct-unit-j3a', transportDeadlineMs: 1000 });
        assert.throws(() => ev.recordCreateAttempt(d.evidenceDir, 'r4', { attemptId: 'J3.b-1', leg: 'J3.b', lookupRef: 'acct-unit-j3b', transportDeadlineMs: 1000 }),
            /J3 already (sent|claimed) its one account create/);
    });
});
