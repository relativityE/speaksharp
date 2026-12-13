'use strict';
// CI guard over the REAL nightly job graph. Continuation was fixed inside the old runner (#2133) and silently
// lost when the nightly moved to one GitHub job per leg: every successor used the implicit success(), so one
// stopped leg skipped all later legs. This test reads .github/workflows/nightly-node.yml itself, so any future
// rewrite that chains a leg without the shared proof gate fails CI instead of reintroducing the cascade.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const WORKFLOWS = path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows');
const ISSUER = 'reviewed-browser-issuer';
const REPORT = 'nightly-journey-report';

/** Top-level jobs of a workflow: { name: { needs: [...], if: '...', uses: '...', outputs: [...] } }. */
function jobsOf(text) {
    const lines = text.split('\n');
    const start = lines.indexOf('jobs:');
    assert.ok(start >= 0, 'workflow has a jobs: block');
    const jobs = {};
    let current = null;
    let inOutputs = false;
    for (const line of lines.slice(start + 1)) {
        const job = /^  ([a-z0-9][\w-]*):\s*$/.exec(line);
        if (job) { current = jobs[job[1]] = { needs: [], if: null, uses: null, outputs: [] }; inOutputs = false; continue; }
        if (!current || /^\S/.test(line)) continue;
        const needs = /^    needs: \[([^\]]*)\]\s*$/.exec(line);
        if (needs) { current.needs = needs[1].split(',').map(s => s.trim()).filter(Boolean); inOutputs = false; continue; }
        const cond = /^    if: \$\{\{ (.+) \}\}\s*$/.exec(line);
        if (cond) { current.if = cond[1]; inOutputs = false; continue; }
        const uses = /^    uses: (\S+)\s*$/.exec(line);
        if (uses) { current.uses = uses[1]; inOutputs = false; continue; }
        if (/^    outputs:\s*$/.test(line)) { inOutputs = true; continue; }
        if (/^    \S/.test(line)) { inOutputs = false; continue; }
        const out = inOutputs && /^      ([a-z_][\w-]*):/.exec(line);
        if (out) current.outputs.push(out[1]);
    }
    return jobs;
}

/** The workflow_call outputs a reusable workflow exposes. */
function callOutputsOf(text) {
    const m = /^  workflow_call:\n(?:    .*\n|\n)*?    outputs:\n((?:      .*\n|        .*\n)+)/m.exec(text);
    return m ? [...m[1].matchAll(/^      ([a-z_][\w-]*):/gm)].map(x => x[1]) : [];
}

const read = f => fs.readFileSync(path.join(WORKFLOWS, f), 'utf8');

/** The reusable workflow's next_safe value must concatenate its jobs' outputs: exactly one job ran and said 'true'. */
const MAPPING = /^        value: \$\{\{ format\('\{0\}\{1\}', jobs\.([\w-]+)\.outputs\.next_safe, jobs\.([\w-]+)\.outputs\.next_safe\) \}\}$/m;
function mappedJobs(text) {
    const block = /^  workflow_call:\n    outputs:\n      next_safe:\n((?:        .*\n)+)/m.exec(text);
    const m = block && MAPPING.exec(block[1]);
    return m ? [m[1], m[2]] : null;
}
/** Evaluate the mapping exactly as GitHub does: a skipped job's output is the empty string. */
function mappedValue(text, outputs) {
    const [a, b] = mappedJobs(text);
    return `${outputs[a] ?? ''}${outputs[b] ?? ''}`;
}
/** A producing job: next_safe output wired from its next-safe step, which runs the shared CLI unless cancelled. */
function producerFailures(text, job) {
    const start = text.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
    if (start < 0) return [`${job}: job missing`];
    const rest = text.slice(start + 1);
    const end = rest.search(/^  [a-z0-9][\w-]*:\s*$/m);
    const body = end < 0 ? rest : rest.slice(0, end);
    const f = [];
    if (!/^    outputs:\n      next_safe: \$\{\{ steps\.next-safe\.outputs\.next_safe \}\}$/m.test(body)) f.push(`${job}: outputs.next_safe must come from steps.next-safe`);
    const step = /^      - name: [^\n]+\n        id: next-safe\n        if: \$\{\{ (!cancelled\(\)[^\n]*) \}\}\n(?:        env:\n(?:          [^\n]+\n)+)?        run: node tools\/cloud-test\/nightly\/next-safe-cli\.cjs [a-z-]+ "[^"\n]+" "\$\{\{ steps\.(test|stack_start)\.outcome \}\}"$/m.exec(body);
    if (!step) f.push(`${job}: needs a final next-safe step running next-safe-cli.cjs on its credentialed step outcome`);
    else if (/always\(\)|\|\|/.test(step[1])) f.push(`${job}: next-safe step condition must not use always() or OR`);
    return f;
}

/** Every chained leg: a job that needs the issuer and exactly one earlier leg. */
function chainedLegs(jobs) {
    return Object.entries(jobs)
        .filter(([name, j]) => name !== REPORT && j.needs.includes(ISSUER) && j.needs.length === 2)
        .map(([name, j]) => ({ name, prev: j.needs.find(n => n !== ISSUER), cond: j.if }));
}

function guardFailures(nodeText, readChild = read) {
    const jobs = jobsOf(nodeText);
    const failures = [];
    const legs = chainedLegs(jobs);
    if (legs.length === 0) failures.push('no chained legs found');
    for (const { name, prev, cond } of legs) {
        const c = cond ?? '';
        if (!c.startsWith('!cancelled() && ')) failures.push(`${name}: must start with !cancelled()`);
        if (!c.includes(`needs.${prev}.outputs.next_safe == 'true'`))
            failures.push(`${name}: must require needs.${prev}.outputs.next_safe == 'true'`);
        if (/\bresult\s*==\s*'success'|\bsuccess\(\)|\balways\(\)|\|\|/.test(c))
            failures.push(`${name}: a success()/result/always() path must not bypass next_safe`);
        if (!c.includes("needs.reviewed-browser-issuer.outputs.admitted == 'true'"))
            failures.push(`${name}: must keep the issuer admission gate`);
        const p = jobs[prev];
        if (!p) { failures.push(`${name}: predecessor ${prev} is not a job`); continue; }
        const exposes = p.uses
            ? callOutputsOf(readChild(path.basename(p.uses))).includes('next_safe')
            : p.outputs.includes('next_safe');
        if (!exposes) { failures.push(`${prev}: must expose a next_safe output for ${name}`); continue; }
        const childText = p.uses ? readChild(path.basename(p.uses)) : nodeText;
        const producers = p.uses ? mappedJobs(childText) : [prev];
        if (!producers) failures.push(`${prev}: next_safe must be format('{0}{1}', <one job>, <sibling>) with no OR`);
        for (const job of producers ?? []) for (const f of producerFailures(childText, job)) failures.push(`${prev}/${f}`);
    }
    return failures;
}

test('every chained nightly leg is gated on its predecessor\'s next_safe proof, with no success bypass', () => {
    assert.deepEqual(guardFailures(read('nightly-node.yml')), []);
});

test('the chain is the full serial order from J1 to J9.a (no leg left unchained or dropped)', () => {
    const jobs = jobsOf(read('nightly-node.yml'));
    const legs = chainedLegs(jobs);
    const order = ['coaching-j1'];
    for (let next = legs.find(l => l.prev === order.at(-1)); next; next = legs.find(l => l.prev === order.at(-1)))
        order.push(next.name);
    assert.equal(order.at(-1), 'sandbox-j9-a');
    assert.equal(order.length, legs.length + 1, 'every chained leg is on the single serial path');
});

test('negative control: the pre-fix graph (implicit success chain) is rejected', () => {
    const bad = [
        'jobs:',
        `  ${ISSUER}:`,
        "    if: ${{ inputs.mode == 'full-once' }}",
        '  coaching-j1:',
        `    needs: [${ISSUER}]`,
        "    if: ${{ inputs.mode == 'full-once' && needs.reviewed-browser-issuer.outputs.admitted == 'true' }}",
        '    outputs:',
        '      next_safe: x',
        '  trial-j1-e:',
        `    needs: [${ISSUER}, coaching-j1]`,
        "    if: ${{ inputs.mode == 'full-once' && needs.reviewed-browser-issuer.outputs.admitted == 'true' }}",
        '',
    ].join('\n');
    const f = guardFailures(bad);
    assert.ok(f.some(x => x.includes('!cancelled()')));
    assert.ok(f.some(x => x.includes("needs.coaching-j1.outputs.next_safe == 'true'")));
});

test('negative control: a result == success bypass is rejected even with the proof term present', () => {
    const bad = [
        'jobs:',
        `  ${ISSUER}:`,
        '  coaching-j1:',
        '    outputs:',
        '      next_safe: x',
        '  trial-j1-e:',
        `    needs: [${ISSUER}, coaching-j1]`,
        "    if: ${{ !cancelled() && needs.reviewed-browser-issuer.outputs.admitted == 'true' && (needs.coaching-j1.result == 'success' || needs.coaching-j1.outputs.next_safe == 'true') }}",
        '',
    ].join('\n');
    assert.ok(guardFailures(bad).some(x => x.includes('bypass')));
});

test('negative control: a predecessor that does not expose next_safe is rejected', () => {
    const bad = [
        'jobs:',
        `  ${ISSUER}:`,
        '  coaching-j1:',
        "    if: ${{ inputs.mode == 'full-once' }}",
        '  trial-j1-e:',
        `    needs: [${ISSUER}, coaching-j1]`,
        "    if: ${{ !cancelled() && needs.reviewed-browser-issuer.outputs.admitted == 'true' && needs.coaching-j1.outputs.next_safe == 'true' }}",
        '',
    ].join('\n');
    assert.ok(guardFailures(bad).some(x => x.includes('must expose a next_safe output')));
});

// ---- End-to-end over the real graph: a deliberately failed J1, evaluated with the workflow's own conditions ----
const { legProof } = require('../leg-proof.cjs');
const { buildHostedNightlyReport } = require('../hosted-nightly-report.cjs');

/** Evaluate exactly the condition terms the nightly uses; any other term is a test failure, not a guess. */
function evaluate(cond, { cancelled, inputs, outputs }) {
    // GitHub adds an implicit success() when no status function is present; the issuer succeeded here, so it
    // reduces to "the run was not cancelled".
    if (!/\b(cancelled|success|failure|always)\(\)/.test(cond) && cancelled) return false;
    return cond.split(' && ').every(term => {
        if (term === '!cancelled()') return !cancelled;
        let m = /^inputs\.([\w-]+) == '([^']*)'$/.exec(term);
        if (m) return inputs[m[1]] === m[2];
        m = /^needs\.([\w-]+)\.outputs\.([\w-]+) == '([^']*)'$/.exec(term);
        if (m) return (outputs[m[1]] ?? {})[m[2]] === m[3];
        throw new Error(`unsupported condition term: ${term}`);
    });
}

const O = 'a'.repeat(40), S = 'b'.repeat(40), RUN = '48964884535';
const BIND = { runId: RUN, attempt: 1, orchestrationSha: O, servedSha: S };
const kindOf = name => name.startsWith('coaching-') ? 'coaching' : name === 'trial-j1-e' ? 'trial'
    : name === 'sandbox-deletion' ? 'sandbox-deletion' : name.startsWith('sandbox-') ? 'sandbox-billing' : 'ordinary';
const dispatchOf = name => name.replace(/^(ordinary|coaching)-/, '').toUpperCase().replace(/-([A-Z])$/, (_, x) => '.' + x.toLowerCase());
const { DISPATCHES } = require('../regression-sequence.cjs');
const ownedLegs = id => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();
const SANDBOX_JOURNEY = { 'sandbox-j2': 'conversion', 'sandbox-j9-a': 'paid_account_kept' };
function cleanFailure(name) {
    const kind = kindOf(name);
    if (kind === 'ordinary') return { qualification: 'nightly-only', admitted: true, executed: true, cleanup: 'verified',
        identity: { ...BIND, dispatchId: dispatchOf(name) }, legs: { [dispatchOf(name)]: 'FAIL' } };
    if (kind === 'coaching') return { admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ownedLegs(dispatchOf(name)), legs: Object.fromEntries(ownedLegs(dispatchOf(name)).map(l => [l, 'HOLD'])) };
    if (kind === 'trial') return { admitted: true, executed: true, stop: false, cleanupVerified: true, binding: BIND, rows: {} };
    return { journey: SANDBOX_JOURNEY[name], schema: kind === 'sandbox-deletion' ? 'account-deletion-combined/v1' : 'billing-local-stack-combined/v4',
        release: O, stackRun: `billing-local-stack-${RUN}-1`, stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED' };
}
function bindingFor(name) {
    const kind = kindOf(name);
    if (kind.startsWith('sandbox')) return { runId: RUN, attempt: 1, orchestrationSha: O, journey: SANDBOX_JOURNEY[name] };
    return kind === 'trial' ? { ...BIND, dispatchId: 'J1.e' } : { ...BIND, dispatchId: dispatchOf(name) };
}

/** Run the chain: each executed leg's next_safe comes from the real shared proof over its disposition. */
function simulate(j1Disposition, { cancelled = false } = {}) {
    const jobs = jobsOf(read('nightly-node.yml'));
    const legs = chainedLegs(jobs);
    const order = ['coaching-j1'];
    for (let n = legs.find(l => l.prev === order.at(-1)); n; n = legs.find(l => l.prev === order.at(-1))) order.push(n.name);
    const outputs = { [ISSUER]: { admitted: 'true', run_mode: 'full-once' } };
    const ran = [];
    for (const name of order) {
        if (!evaluate(jobs[name].if, { cancelled, inputs: { mode: 'full-once' }, outputs })) continue;
        ran.push(name);
        const disposition = name === 'coaching-j1' ? j1Disposition : cleanFailure(name);
        const proof = legProof({ kind: kindOf(name), binding: bindingFor(name), testStep: 'failure',
            bytes: Buffer.from(JSON.stringify(disposition)) });
        outputs[name] = { next_safe: proof.nextSafe ? 'true' : 'false' };
    }
    return { order, ran };
}

test('end-to-end: J1 fails but proves cleanup → J1.e and every later leg still run', () => {
    const { order, ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD', 'J1.c': 'HOLD', 'J1.d': 'HOLD' } });
    assert.deepEqual(ran, order);
    assert.equal(ran[1], 'trial-j1-e');
});

test('end-to-end: J1 fails and leaves cleanup unproven → the chain stops after J1, and the report counts nothing', () => {
    const { ran } = simulate({ admitted: true, executed: false, reason: 'coaching-launched-without-exact-proof',
        stop: true, binding: BIND });
    assert.deepEqual(ran, ['coaching-j1']);
    // Skipped legs leave no receipts; the report never credits a leg that did not run.
    const report = buildHostedNightlyReport({ binding: BIND, receipts: [] });
    assert.equal(report.executed, 0);
    assert.equal(report.cleanupComplete, false);
    assert.ok(report.journeys.every(j => j.outcome === 'NOT RUN'));
});

test('end-to-end: a cancelled run starts no further leg', () => {
    const { ran } = simulate({ admitted: true, executed: true, stop: false, binding: BIND, legs: {} }, { cancelled: true });
    assert.deepEqual(ran, []);
});

test('reusable-workflow mapping: exactly one producing job decides; a skipped sibling is empty, never a bypass', () => {
    for (const file of ['nightly-ordinary-journey.yml', 'billing-local-stack-journey.yml']) {
        const text = read(file);
        const [a, b] = mappedJobs(text);
        assert.equal(mappedValue(text, { [a]: 'true' }), 'true', `${file}: ${a} safe, ${b} skipped`);
        assert.equal(mappedValue(text, { [b]: 'true' }), 'true', `${file}: ${b} safe, ${a} skipped`);
        assert.notEqual(mappedValue(text, { [a]: 'false' }), 'true');
        assert.notEqual(mappedValue(text, {}), 'true', 'both skipped');
        assert.notEqual(mappedValue(text, { [a]: 'true', [b]: 'false' }), 'true', 'one unsafe job is never outvoted');
        assert.notEqual(mappedValue(text, { [a]: 'true', [b]: 'true' }), 'true', 'two producers is not the expected shape');
    }
});

test('negative control: an OR in a successor condition or in the output mapping is rejected', () => {
    const node = [
        'jobs:',
        `  ${ISSUER}:`,
        '  coaching-j1:',
        '    uses: ./.github/workflows/child.yml',
        '  trial-j1-e:',
        `    needs: [${ISSUER}, coaching-j1]`,
        "    if: ${{ !cancelled() && needs.reviewed-browser-issuer.outputs.admitted == 'true' && needs.coaching-j1.outputs.next_safe == 'true' || inputs.mode == 'full-once' }}",
        '',
    ].join('\n');
    const child = [
        'on:',
        '  workflow_call:',
        '    outputs:',
        '      next_safe:',
        "        value: ${{ (jobs.a.outputs.next_safe == 'true' || jobs.b.outputs.next_safe == 'true') && 'true' || 'false' }}",
        '    inputs:',
        '',
    ].join('\n');
    const f = guardFailures(node, () => child);
    assert.ok(f.some(x => x.includes('bypass')));
    assert.ok(f.some(x => x.includes('no OR')));
});

module.exports = { jobsOf, callOutputsOf, guardFailures };
