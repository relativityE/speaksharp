"use strict";
// G12 (NOT-RUN-GATES.md, Dec 25): J5.c's two isolated checks on their OWN disposable local stack, bound to this run and that stack,
// credited only on that stack's own proven teardown, and no longer dependent on J2 having run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { CASES, COMBINED_FILE, artifactName, combineRetentionStack, readRetentionStack, stackRunOf } = require('../retention-stack-receipt.cjs');
const { reportFromHostedArtifacts } = require('../hosted-nightly-report-cli.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { REQUIRED_PRODUCT_IDS } = require('../coaching-row-allowlist.cjs');
const { stackIdentitySha256 } = require('../../../../tests/billing/user-journey/localStackResources.mjs');

const sha = (c) => c.repeat(40);
const binding = { runId: '913', attempt: 1, orchestrationSha: sha('c'), servedSha: sha('b') };
const STACK = stackRunOf('913', 1);
const digest = (b) => createHash('sha256').update(b).digest('hex');
const keep = { enforcement: 'ON', checkpointKeptBeforeKeep: true, checkpointGoneAfterKeep: true, chargeUnchanged: true, recovered: false };
const FACTS = {
    late_retry_save: { ...keep, rowOtherwiseUnchanged: true, completedRows: 1, transcriptKept: true, historyInterruptedItems: 0, closedTabNoticeShown: false, rowsAfterReplay: 1 },
    never_return: { ...keep, onlyCheckpointChanged: true, transcript: false, completedRows: 0, laterNoticeShown: false, laterHistoryInterruptedItems: 0, savingOffCheckpoints: 0 },
};
const receipt = (kase, over = {}) => ({ schema: 'closed-tab-retention/v1', case: kase, status: 'PASS', stage: 'finished', reason: null,
    enforcement: 'ON', enforcementOff: 'NOT_EXERCISED', schedule: 'NOT_EXERCISED', facts: FACTS[kase], release: binding.orchestrationSha,
    stackRun: STACK, run: '913', attempt: '1', ...over });
const identity = (over = {}) => ({ schema: 'billing-local-stack-identity/v1', project: STACK,
    database: { container: 'c1', volume: `supabase_db_${STACK}`, systemIdentifier: '7212345678901234567' },
    containers: ['c1', 'c2'], volumes: [`supabase_db_${STACK}`], networks: ['n1'], ...over });
// The verifier's own proof names the captured identity by its canonical digest (localStackResources.mjs stackIdentitySha256).
const destroyed = (over = {}) => ({ schema: 'billing-local-stack-destroyed/v2', project: STACK, databaseSystemIdentifier: '7212345678901234567',
    identitySha256: stackIdentitySha256(identity(), STACK), containers: 2, volumes: 1, networks: 1, destroyed: true, ...over });
// Another stack of this run with the same counts and database: only the container and network names differ.
const twin = () => identity({ containers: ['c1', 'c9'], networks: ['n9'] });
const OK_STEPS = { stackStart: 'success', checks: 'success', stackStop: 'success', stackDestroyed: 'success' };
const filesOf = (o = {}) => new Map(Object.entries({ identity: identity(), destroyed: destroyed(),
    late_retry_save: receipt('late_retry_save'), never_return: receipt('never_return'), ...o })
    .filter(([, v]) => v !== undefined).map(([k, v]) => [k, Buffer.from(JSON.stringify(v))]));

test('combine: this run, this stack, both receipts bound by their bytes, teardown PASSED; no Stripe, no provider', () => {
    const files = filesOf();
    const c = combineRetentionStack({ binding, files, steps: OK_STEPS });
    assert.equal(c.result, 'PASSED');
    assert.deepEqual([c.teardown, c.stackStopped, c.stackDestroyed, c.stackRun], ['PASSED', 'PASSED', 'PASSED', STACK]);
    assert.deepEqual([c.stripe, c.provider, c.productionAccounts, c.leg], ['none', 'none', 0, 'J5.c']);
    for (const k of CASES) assert.equal(c.receipts[k], digest(files.get(k)));
    assert.deepEqual(c.defects, []);
});

test('combine: every unbound or unproven input is a named defect; teardown PASSES only on the checked stop and the exact proof', () => {
    const cases = [
        ['another stack\'s identity', { files: filesOf({ identity: identity({ project: stackRunOf('912', 1) }) }) }, ['stack_identity_unbound', 'stack_destruction_unproven']],
        ['a partial start', { files: filesOf({ identity: identity({ schema: 'billing-local-stack-identity/partial-v1' }) }) }, ['stack_identity_unbound', 'stack_destruction_unproven']],
        ['a proof for fewer containers', { files: filesOf({ destroyed: destroyed({ containers: 1 }) }) }, ['stack_destruction_unproven']],
        ['a proof of another database', { files: filesOf({ destroyed: destroyed({ databaseSystemIdentifier: '1' }) }) }, ['stack_destruction_unproven']],
        ['no proof file', { files: filesOf({ destroyed: undefined }) }, ['stack_destruction_unproven']],
        // Review, next batch: equal counts never stand in for the exact stack. A well-formed but wrong digest, or the digest of
        // another identity with the same counts, never credits the teardown.
        ['a proof with a well-formed but wrong digest', { files: filesOf({ destroyed: destroyed({ identitySha256: 'e'.repeat(64) }) }) }, ['stack_destruction_unproven']],
        ['a proof of a same-count twin stack', { files: filesOf({ destroyed: destroyed({ identitySha256: stackIdentitySha256(twin(), STACK) }) }) }, ['stack_destruction_unproven']],
        ['the captured twin against this stack\'s proof', { files: filesOf({ identity: twin() }) }, ['stack_destruction_unproven']],
        ['a failed stop', { steps: { ...OK_STEPS, stackStop: 'failure' } }, ['stack_stop_unproven']],
        ['a destruction step that did not succeed', { steps: { ...OK_STEPS, stackDestroyed: 'skipped' } }, ['stack_destruction_unproven']],
        ['another run\'s receipt', { files: filesOf({ never_return: receipt('never_return', { run: '912' }) }) }, ['never_return_receipt_unbound']],
        ['J2\'s stack of another attempt', { files: filesOf({ late_retry_save: receipt('late_retry_save', { stackRun: stackRunOf('913', 2) }) }) }, ['late_retry_save_receipt_unbound']],
        ['another release', { files: filesOf({ late_retry_save: receipt('late_retry_save', { release: sha('d') }) }) }, ['late_retry_save_receipt_unbound']],
    ];
    for (const [why, over, defects] of cases) {
        const c = combineRetentionStack({ binding, files: over.files ?? filesOf(), steps: over.steps ?? OK_STEPS });
        assert.equal(c.result, 'NOT_PROVEN', why);
        assert.deepEqual(c.defects, defects, why);
        if (defects.some((d) => d.startsWith('stack_'))) assert.equal(c.teardown, 'NOT_PROVEN', why);
        else assert.equal(c.teardown, 'PASSED', why);
    }
    assert.deepEqual(combineRetentionStack({ binding: { ...binding, attempt: 2 }, files: filesOf(), steps: OK_STEPS }).defects[0], 'binding_invalid');
});

// ---- the report: the checks run and count when J2 did not run ----
async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'retention-stack-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const write = async (artifact, file, body) => {
        await fs.mkdir(path.join(root, artifact), { recursive: true });
        await fs.writeFile(path.join(root, artifact, file), typeof body === 'string' ? body : JSON.stringify(body));
    };
    const ownStack = async ({ files = filesOf(), steps = OK_STEPS, combined } = {}) => {
        const c = combined ?? combineRetentionStack({ binding, files, steps });
        for (const k of CASES) if (files.has(k)) await write(artifactName('913'), `${k}.json`, files.get(k).toString('utf8'));
        await write(artifactName('913'), COMBINED_FILE, c);
        return c;
    };
    return { root, write, ownStack };
}
const plan = () => {
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: binding.servedSha }, checkoutSha: binding.orchestrationSha, input: { runId: '913', attempt: 1 } });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const isolated = ['late-retry-save-saves-once', 'never-return-take-keeps-nothing-past-its-keep'];
const liveRows = REQUIRED_PRODUCT_IDS.get('abandon-and-two-tabs-close-tab').filter((id) => !isolated.includes(id));
const liveJ5c = { admitted: true, executed: true, identity: { ...binding, dispatchId: 'J5.c' }, qualification: 'nightly-only', cleanup: 'verified',
    reason: 'independent-telemetry-readback-not-proven', legs: { 'J5.c': 'HOLD' }, product: { 'J5.c': 'HOLD' }, telemetry: 'not-declared',
    rows: { 'J5.c': Object.fromEntries(liveRows.map((id) => [id, 'PASS'])) },
    diagnostics: { byOwner: { 'J5.c': { notPassing: isolated.map((id) => ({ id, verdict: 'HOLD' })), truncated: 0 } }, unlisted: 0 } };

test('G12: with NO J2 artifact at all (J2 never ran), J5.c\'s two checks execute on their own stack, PASS, and complete J5.c', async (t) => {
    const f = await fixture(t);
    const p = plan();
    await f.write('nightly-plan-913-1', 'nightly-plan.json', p);
    await f.write('nightly-disposition-J5.c-913-1', 'nightly-disposition.json', liveJ5c);
    await f.ownStack();
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: p.digest, jobResults: { 'sandbox-j2': 'skipped' } });
    assert.deepEqual(v.supplemental.closedTabRetention.map((c) => [c.check, c.outcome, c.cleanupVerified]),
        [['late_retry_save', 'PASS', true], ['never_return', 'PASS', true]]);
    assert.equal(v.journeys.find((j) => j.journey === 'J5').subtests.find((l) => l.id === 'J5.c').outcome, 'PASS');
    assert.ok(!v.selection.invalid.some((x) => x.leg === 'J5.c'), 'J5.c is not INVALID: its checks ran on their own stack');
    // J2 itself is still named for its own reason; J5.c no longer inherits it.
    assert.ok(v.selection.invalid.some((x) => x.leg === 'J2'));
});

test('G12: evidence on J2\'s old artifact is never credited; foreign or edited bytes are NOT RUN; an unproven own teardown is HOLD and named', async (t) => {
    const f = await fixture(t);
    // The old path: J2's stack artifact, even bound to this run, is not this job's stack.
    for (const k of CASES) await f.write(`billing-local-stack-closed-tab-retention-913`, `${k}.json`, receipt(k));
    let r = await readRetentionStack(f.root, binding);
    assert.deepEqual([r.runBound, r.cases.late_retry_save.bound, r.cases.never_return.bound], [false, false, false]);
    let v = await reportFromHostedArtifacts({ root: f.root, binding });
    assert.deepEqual(v.supplemental.closedTabRetention.map((c) => c.outcome), ['NOT RUN', 'NOT RUN']);
    // Bytes that differ from the ones the combined receipt names.
    const c = await f.ownStack();
    await f.write(artifactName('913'), 'never_return.json', receipt('never_return', { reason: 'x' }));
    r = await readRetentionStack(f.root, binding);
    assert.deepEqual([r.runBound, r.cases.late_retry_save.bound, r.cases.never_return.bound], [true, true, false]);
    // A combined receipt of another run binds nothing.
    await f.ownStack({ combined: { ...c, binding: { ...c.binding, runId: '912' } } });
    assert.equal((await readRetentionStack(f.root, binding)).runBound, false);
    // Teardown not proven on its own stack: both checks HOLD (facts PASS), and the run is INVALID for exactly that reason.
    await f.ownStack({ steps: { ...OK_STEPS, stackDestroyed: 'failure' } });
    const p = plan();
    await f.write('nightly-plan-913-1', 'nightly-plan.json', p);
    await f.write('nightly-disposition-J5.c-913-1', 'nightly-disposition.json', liveJ5c);
    v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: p.digest });
    assert.deepEqual(v.supplemental.closedTabRetention.map((x) => [x.outcome, x.cleanupVerified]), [['HOLD', false], ['HOLD', false]]);
    assert.deepEqual(v.selection.invalid.find((x) => x.leg === 'J5.c'), { leg: 'J5.c', reason: 'isolated-checks-cleanup-unproven' });
    // A failing fact on its own proven stack is FAIL, never completed.
    await f.ownStack({ files: filesOf({ late_retry_save: receipt('late_retry_save', { facts: { ...FACTS.late_retry_save, rowsAfterReplay: 2 } }) }) });
    v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: p.digest });
    assert.deepEqual(v.supplemental.closedTabRetention.map((x) => x.outcome), ['FAIL', 'PASS']);
    assert.notEqual(v.journeys.find((j) => j.journey === 'J5').subtests.find((l) => l.id === 'J5.c').outcome, 'PASS');
});

// ---- each own-stack row on its own, whatever holds J5.c ----
/** J5.c as run 51804393186 left it: every live row PASS, the two own-stack rows held, and the unrelated watchdog held too. */
const heldByWatchdog = { ...liveJ5c, diagnostics: { byOwner: { 'J5.c': { notPassing: [...liveJ5c.diagnostics.byOwner['J5.c'].notPassing,
    { id: 'fail-early-watchdog', verdict: 'HOLD' }], truncated: 0 } }, unlisted: 0 } };
const subsetPlan = () => {
    const r = selectionRecord({ binding: { state: 'MATCH', servedSha: binding.servedSha }, checkoutSha: binding.orchestrationSha,
        input: { runId: '913', attempt: 1, request: { mode: 'custom', ids: ['J5.c'] }, authorized: ['J5.c'] } });
    assert.equal(r.state, 'PLANNED', r.reason);
    return r.plan;
};
const [LATE, NEVER] = isolated;
async function reported(t, { live = heldByWatchdog, p = plan(), stack, spoil } = {}) {
    const f = await fixture(t);
    await f.write('nightly-plan-913-1', 'nightly-plan.json', p);
    if (live) await f.write('nightly-disposition-J5.c-913-1', 'nightly-disposition.json', live);
    if (stack !== null) await f.ownStack(stack);
    await spoil?.(f);
    const v = await reportFromHostedArtifacts({ root: f.root, binding, planDigest: p.digest, jobResults: { 'sandbox-j2': 'skipped' } });
    const row = (id) => { const { status, reason } = v.selection.subtests[`J5.c::${id}`]; return `${status} ${reason}`; };
    const planned = (id) => { const { result, reason } = v.supplemental.plannedChecks.legs['J5.c'][id]; return reason ? `${result} ${reason}` : result; };
    return { v, late: row(LATE), never: row(NEVER), planned: [planned(LATE), planned(NEVER)], parent: v.selection.parents['J5.c'],
        leg: v.journeys.find((j) => j.journey === 'J5').subtests.find((l) => l.id === 'J5.c') };
}
const failedLate = () => ({ files: filesOf({ late_retry_save: receipt('late_retry_save', { facts: { ...FACTS.late_retry_save, rowsAfterReplay: 2 } }) }) });

test('a watchdog HOLD with both own-stack checks PASS shows two PASS rows, and J5.c stays held (full plan and subset)', async (t) => {
    for (const p of [plan(), subsetPlan()]) {
        const r = await reported(t, { p });
        assert.deepEqual([r.late, r.never], ['PASS evaluated-pass', 'PASS evaluated-pass'], p.scope);
        assert.deepEqual(r.planned, ['PASS', 'PASS']);
        assert.ok(liveRows.every((id) => r.v.selection.subtests[`J5.c::${id}`].status === 'PASS'), 'its live rows keep their own results');
        assert.equal(r.parent.status, 'NOT_SET', p.scope);
        assert.equal(r.leg.outcome, 'HOLD');
        assert.notEqual(r.v.selection.verdict, 'PASS');
        assert.equal(r.v.selection.fullPass, false);
        // The gap names what missed; the two rows that have a result are not listed as absent.
        if (p.scope === 'full') assert.deepEqual([r.leg.contractGap.absent, r.leg.contractGap.conditions], [[], ['product-not-pass']]);
    }
});

test('one own-stack FAIL is that row\'s named FAIL and J5.c is never a PASS, whether its live run is held or clean', async (t) => {
    for (const p of [plan(), subsetPlan()]) for (const live of [heldByWatchdog, liveJ5c]) {
        const r = await reported(t, { p, live, stack: failedLate() });
        assert.deepEqual([r.late, r.never], ['FAIL evaluated-fail', 'PASS evaluated-pass']);
        assert.deepEqual(r.planned, ['FAIL check-failed', 'PASS']);
        assert.deepEqual(r.parent, { status: 'FAIL', reason: 'observed-fail', launched: true });
        assert.ok(r.v.selection.failed.includes('J5.c'));
    }
});

test('own-stack rows of another run, another stack, edited bytes or an unproven teardown are named, never PASS or FAIL', async (t) => {
    const combined = combineRetentionStack({ binding, files: filesOf(), steps: OK_STEPS });
    const NOT_RUN = 'NOT_SET isolated-check-not-run';
    for (const [why, opts, want] of [
        ['no own stack', { stack: null }, [NOT_RUN, NOT_RUN]],
        ['another run\'s combined receipt', { stack: { combined: { ...combined, binding: { ...combined.binding, runId: '912' } } } }, [NOT_RUN, NOT_RUN]],
        ['another run\'s check', { stack: { files: filesOf({ never_return: receipt('never_return', { run: '912' }) }) } }, ['PASS evaluated-pass', NOT_RUN]],
        ['another stack\'s check', { stack: { files: filesOf({ late_retry_save: receipt('late_retry_save', { stackRun: stackRunOf('913', 2) }) }) } }, [NOT_RUN, 'PASS evaluated-pass']],
        ['edited bytes', { spoil: (f) => f.write(artifactName('913'), 'never_return.json', receipt('never_return', { reason: 'x' })) }, ['PASS evaluated-pass', NOT_RUN]],
        ['teardown not proven, one check failing', { stack: { ...failedLate(), steps: { ...OK_STEPS, stackDestroyed: 'failure' } } },
            Array(2).fill('NOT_SET isolated-check-cleanup-unproven')],
        ['an unfinished check', { stack: { files: filesOf({ late_retry_save: receipt('late_retry_save', { stage: 'opened' }) }) } }, ['NOT_SET isolated-check-held', 'PASS evaluated-pass']],
    ]) {
        const r = await reported(t, opts);
        assert.deepEqual([r.late, r.never], want, why);
        assert.notEqual(r.parent.status, 'PASS', why);
    }
    // A live run that claims the two rows itself proves neither.
    const claimed = { ...liveJ5c, rows: { 'J5.c': Object.fromEntries([...liveRows, ...isolated].map((id) => [id, 'PASS'])) } };
    const r = await reported(t, { live: claimed, stack: null });
    assert.deepEqual([r.late, r.never, r.parent.status], [NOT_RUN, NOT_RUN, 'NOT_SET']);
});

test('with no usable live J5.c receipt the own-stack rows still read their own result, and J5.c is INVALID, never PASS', async (t) => {
    const r = await reported(t, { live: null });
    assert.deepEqual([r.late, r.never], ['PASS evaluated-pass', 'PASS evaluated-pass']);
    assert.deepEqual(r.planned, ['PASS', 'PASS']);
    assert.equal(r.parent.status, 'NOT_SET');
    assert.ok(r.v.selection.invalid.some((x) => x.leg === 'J5.c'));
    assert.equal(r.v.selection.subtests[`J5.c::${liveRows[0]}`].reason, 'no-receipt');
    assert.equal((await reported(t, { live: null, stack: failedLate() })).parent.status, 'FAIL');
});

test('the report takes own-stack rows only as exactly J5.c\'s two rows with listed values', () => {
    const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');
    const p = plan(), ok = { result: 'PASS' };
    const read = (ownStack) => buildHostedNightlyReport({ binding, plan: p, receipts: [], ownStack }).selection.subtests[`J5.c::${LATE}`].status;
    assert.equal(read({ [LATE]: ok, [NEVER]: ok }), 'PASS');
    for (const bad of [undefined, null, [], 'x', { [LATE]: ok }, { [LATE]: ok, [NEVER]: ok, 'take-is-recording-before-leaving': ok }, { [LATE]: ok, [NEVER]: { result: 'PASS', reason: 'check-failed' } },
        { [LATE]: ok, [NEVER]: { result: 'FAIL' } }, { [LATE]: ok, [NEVER]: { result: 'NOT_PROVEN', reason: 'check-held' } }, { [LATE]: ok, [NEVER]: null }])
        assert.equal(read(bad), 'NOT_SET', JSON.stringify(bad));
});
