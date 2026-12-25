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

const PLAN = 'fromJSON(needs.reviewed-browser-issuer.outputs.plan_legs)';
const NOT_LEGS = new Set([REPORT, 'nightly-cleanup-writer', 'nightly-duration-gate']);
/** The leg a job's own condition selects it by (Sam 12-17 plan gate), or null. */
const selfLeg = (cond) => {
    const m = new RegExp(String.raw`(?:^| && )contains\(fromJSON\(needs\.reviewed-browser-issuer\.outputs\.plan_legs\), '([^']+)'\)(?: && |$)`).exec(cond ?? '');
    return m ? m[1] : null;
};

/** Every chained leg: a job that needs the issuer and at least one earlier leg (all earlier legs, in run order). */
function chainedLegs(jobs) {
    return Object.entries(jobs)
        .filter(([name, j]) => !NOT_LEGS.has(name) && j.needs.includes(ISSUER) && j.needs.length >= 2)
        .map(([name, j]) => {
            const earlier = j.needs.filter(n => n !== ISSUER);
            return { name, prev: earlier.at(-1), earlier, cond: j.if };
        });
}

function guardFailures(nodeText, readChild = read) {
    const jobs = jobsOf(nodeText);
    const failures = [];
    const legs = chainedLegs(jobs);
    if (legs.length === 0) failures.push('no chained legs found');
    const checked = new Set();
    for (const { name, prev, earlier, cond } of legs) {
        const c = cond ?? '';
        if (!c.startsWith('!cancelled() && ')) failures.push(`${name}: must start with !cancelled()`);
        // Every earlier job gates this one: its next_safe, either bare or behind the exact plan-selection term for that
        // job's own leg. The selection term is the ONLY permitted OR; nothing else may bypass next_safe.
        let rest = c;
        for (const e of earlier) {
            if (!c.includes(`needs.${e}.outputs.next_safe == 'true'`)) failures.push(`${name}: must require needs.${e}.outputs.next_safe == 'true'`);
            const leg = selfLeg(jobs[e]?.if);
            const term = `(!contains(${PLAN}, '${leg}') || needs.${e}.outputs.next_safe == 'true')`;
            if (c.includes(`|| needs.${e}.outputs.next_safe`) && !c.includes(term))
                failures.push(`${name}: the selection term for ${e} must use ${e}'s own leg`);
            rest = rest.split(term).join('SELECTED');
        }
        if (/\bresult\s*==\s*'success'|\bsuccess\(\)|\balways\(\)|\|\|/.test(rest))
            failures.push(`${name}: a success()/result/always() path must not bypass next_safe`);
        if (!c.includes("needs.reviewed-browser-issuer.outputs.admitted == 'true'"))
            failures.push(`${name}: must keep the issuer admission gate`);
        for (const e of earlier) {
            if (checked.has(e)) continue;
            checked.add(e);
            const p = jobs[e];
            if (!p) { failures.push(`${name}: predecessor ${e} is not a job`); continue; }
            const exposes = p.uses
                ? callOutputsOf(readChild(path.basename(p.uses))).includes('next_safe')
                : p.outputs.includes('next_safe');
            if (!exposes) { failures.push(`${e}: must expose a next_safe output for ${name}`); continue; }
            const childText = p.uses ? readChild(path.basename(p.uses)) : nodeText;
            const producers = p.uses ? mappedJobs(childText) : [e];
            if (!producers) failures.push(`${e}: next_safe must be format('{0}{1}', <one job>, <sibling>) with no OR`);
            for (const job of producers ?? []) for (const f of producerFailures(childText, job)) failures.push(`${e}/${f}`);
        }
    }
    return failures;
}

// ---- Layout A (PO 12-22 00:33Z, Sam's go 01:22Z): J1 → J1.e, then three lanes side by side, then J6 alone ----
// Written out here, not read from nightly-job-gates.cjs, so an edit to either the table or the workflow that changes the
// reviewed layout fails CI.
const LAYOUT_A = Object.freeze({
    prefix: ['coaching-j1', 'trial-j1-e'],
    lanes: {
        coaching: ['coaching-j3-a', 'coaching-j3-b', 'coaching-j8'],
        ordinary: ['ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c',
            'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c'],
        stripe: ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a'],
    },
    last: 'ordinary-j6',
});
const STRIPE_CHILD = 'billing-local-stack-journey.yml';
const STRIPE_GROUP = 'stripe-commercial-lifecycle';
const laneJobs = () => Object.values(LAYOUT_A.lanes).flat();
const legJobs = jobs => Object.keys(jobs).filter(n => !NOT_LEGS.has(n) && selfLeg(jobs[n].if));
const earlierOf = (jobs, name) => (jobs[name]?.needs ?? []).filter(n => n !== ISSUER);

/** Every way the real graph can leave layout A. Empty means it is layout A, with the Stripe lane inside its group. */
function layoutFailures(nodeText, readChild = read) {
    const jobs = jobsOf(nodeText);
    const f = [];
    const placed = [...LAYOUT_A.prefix, ...laneJobs(), LAYOUT_A.last];
    const legs = legJobs(jobs);
    for (const n of placed) if (!legs.includes(n)) f.push(`dropped: ${n}`);
    for (const n of legs) if (!placed.includes(n)) f.push(`unplaced: ${n}`);
    const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
    LAYOUT_A.prefix.forEach((n, i) => {
        if (jobs[n] && !same(earlierOf(jobs, n), LAYOUT_A.prefix.slice(0, i))) f.push(`${n}: prefix order`);
    });
    for (const [lane, list] of Object.entries(LAYOUT_A.lanes)) list.forEach((n, i) => {
        if (!jobs[n]) return;
        const got = earlierOf(jobs, n);
        for (const p of LAYOUT_A.prefix) if (!got.includes(p)) f.push(`${n}: must wait on ${p}`);
        for (const p of list.slice(0, i)) if (!got.includes(p)) f.push(`${n}: ${lane} lane order (must wait on ${p})`);
        for (const p of got) if (!LAYOUT_A.prefix.includes(p) && !list.slice(0, i).includes(p))
            f.push(`${n}: waits on ${p} outside its ${lane} lane`);
    });
    const j6 = earlierOf(jobs, LAYOUT_A.last);
    if (jobs[LAYOUT_A.last]) for (const n of [...LAYOUT_A.prefix, ...laneJobs()]) if (!j6.includes(n)) f.push(`${LAYOUT_A.last}: overlaps ${n}`);
    for (const n of legs) if (n !== LAYOUT_A.last && earlierOf(jobs, n).includes(LAYOUT_A.last)) f.push(`${n}: waits on ${LAYOUT_A.last}`);
    // The Stripe lane is exactly the jobs that call the local-stack workflow, and that workflow keeps its one group.
    for (const n of legs) {
        const stripe = path.basename(jobs[n].uses ?? '') === STRIPE_CHILD;
        if (stripe !== LAYOUT_A.lanes.stripe.includes(n)) f.push(`${n}: ${stripe ? 'calls the Stripe workflow outside' : 'is in the Stripe lane without'} the Stripe lane`);
    }
    const child = readChild(STRIPE_CHILD);
    if (!new RegExp(`^concurrency:\\n(?:  #[^\\n]*\\n)*  group: ${STRIPE_GROUP}\\n  cancel-in-progress: false\\n`, 'm').test(child))
        f.push(`stripe lane: ${STRIPE_CHILD} must stay in concurrency group ${STRIPE_GROUP} with cancel-in-progress false`);
    return f;
}

/** A run order GitHub could use: every job after all it needs (Kahn's order, file order breaking ties). */
function runOrder(jobs) {
    const legs = legJobs(jobs);
    const done = new Set([ISSUER]);
    const order = [];
    while (order.length < legs.length) {
        const next = legs.find(n => !done.has(n) && jobs[n].needs.every(x => done.has(x) || !legs.includes(x) && x !== ISSUER));
        assert.ok(next, 'the leg graph has a cycle or an unknown need');
        done.add(next); order.push(next);
    }
    return order;
}

test('every chained nightly leg is gated on its predecessor\'s next_safe proof, with no success bypass', () => {
    assert.deepEqual(guardFailures(read('nightly-node.yml')), []);
});

test('the graph is layout A: J1 → J1.e, three lanes in their order, J6 alone after every leg, Stripe lane in its group', () => {
    assert.deepEqual(layoutFailures(read('nightly-node.yml')), []);
    const jobs = jobsOf(read('nightly-node.yml'));
    // Every leg (the first included) is selected by its own plan leg, and each leg job has a distinct one.
    const self = legJobs(jobs).map(n => selfLeg(jobs[n].if));
    assert.equal(self.length, 17);
    assert.equal(new Set(self).size, self.length);
    // The table the workflow is generated from is the same layout.
    const { LAYOUT } = require('../nightly-job-gates.cjs');
    assert.deepEqual(JSON.parse(JSON.stringify(LAYOUT)), JSON.parse(JSON.stringify(LAYOUT_A)));
});

test('negative controls: J6 overlapping a leg, a dropped leg, a lane out of order, a lost J1.e wait, a cross-lane wait and a Stripe job outside its group are all rejected', () => {
    const text = read('nightly-node.yml');
    // Several jobs share an identical needs line, so edit the one inside the named job's own block.
    const editNeeds = (job, edit) => {
        const at = text.indexOf(`\n  ${job}:\n`);
        assert.ok(at >= 0, job);
        const line = text.slice(at).split('\n').find(l => l.startsWith('    needs: ['));
        assert.ok(line, job);
        const pos = text.indexOf(line, at);
        return text.slice(0, pos) + edit(line) + text.slice(pos + line.length);
    };
    const drop = (job, need) => editNeeds(job, l => { assert.ok(l.includes(`, ${need}`), `${job} needs ${need}`); return l.replace(`, ${need}`, ''); });
    const add = (job, need) => editNeeds(job, l => l.replace(/\]$/, `, ${need}]`));
    const has = (t, s, child) => layoutFailures(t, child).some(x => x.includes(s));
    assert.ok(has(drop('ordinary-j6', 'coaching-j8'), 'ordinary-j6: overlaps coaching-j8'));
    assert.ok(has(drop('ordinary-j6', 'sandbox-j9-a'), 'ordinary-j6: overlaps sandbox-j9-a'));
    assert.ok(has(add('ordinary-j7-c', 'ordinary-j6'), 'ordinary-j7-c: waits on ordinary-j6'));
    const j8 = text.indexOf('\n  coaching-j8:\n');
    const afterJ8 = text.indexOf('\n  sandbox-j9-a:\n');
    assert.ok(j8 > 0 && afterJ8 > j8);
    assert.ok(has(text.slice(0, j8) + text.slice(afterJ8), 'dropped: coaching-j8'));
    assert.ok(has(drop('coaching-j3-b', 'coaching-j3-a'), 'coaching-j3-b: coaching lane order (must wait on coaching-j3-a)'));
    assert.ok(has(drop('ordinary-j7-a', 'ordinary-j5-c'), 'ordinary-j7-a: ordinary lane order'));
    assert.ok(has(drop('sandbox-j9-a', 'sandbox-j2'), 'sandbox-j9-a: stripe lane order'));
    assert.ok(has(drop('sandbox-deletion', 'trial-j1-e'), 'sandbox-deletion: must wait on trial-j1-e'));
    assert.ok(has(drop('coaching-j3-a', 'trial-j1-e'), 'coaching-j3-a: must wait on trial-j1-e'));
    assert.ok(has(add('coaching-j3-a', 'ordinary-j4-a'), 'coaching-j3-a: waits on ordinary-j4-a outside its coaching lane'));
    const child = read(STRIPE_CHILD);
    assert.ok(has(text, 'concurrency group', () => child.replace(`group: ${STRIPE_GROUP}`, 'group: some-other-group')));
    assert.ok(has(text, 'concurrency group', () => child.replace('cancel-in-progress: false', 'cancel-in-progress: true')));
    const j4 = text.indexOf('\n  ordinary-j4-a:\n');
    const j4uses = text.slice(j4).split('\n').find(l => l.startsWith('    uses: '));
    const moved = text.slice(0, j4) + text.slice(j4).replace(j4uses, `    uses: ./.github/workflows/${STRIPE_CHILD}`);
    assert.ok(has(moved, 'ordinary-j4-a: calls the Stripe workflow outside the Stripe lane'));
});

test('negative control: dropping one earlier job from a gate, or using another job\'s leg, is rejected', () => {
    const text = read('nightly-node.yml');
    const term = "(!contains(fromJSON(needs.reviewed-browser-issuer.outputs.plan_legs), 'J3.a') || needs.coaching-j3-a.outputs.next_safe == 'true')";
    const line = text.split('\n').find(l => l.startsWith('    if: ') && l.includes("'J3.b') && "));
    assert.ok(line && line.includes(term));
    const dropped = text.replace(line, line.replace(` && ${term}`, ''));
    assert.ok(guardFailures(dropped).some(x => x.includes("coaching-j3-b: must require needs.coaching-j3-a.outputs.next_safe == 'true'")));
    const wrongLeg = text.replace(line, line.replace(term, term.replace("'J3.a'", "'J9.a'")));
    assert.ok(guardFailures(wrongLeg).some(x => x.includes("must use coaching-j3-a's own leg")));
    const extraOr = text.replace(line, line.replace(term, `${term} || needs.reviewed-browser-issuer.outputs.admitted == 'true'`));
    assert.ok(guardFailures(extraOr).some(x => x.includes('bypass')));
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
    const term = (t) => {
        if (t === '!cancelled()') return !cancelled;
        let m = /^\((.+) \|\| (.+)\)$/.exec(t);
        if (m) return term(m[1]) || term(m[2]);
        m = /^(!?)contains\(fromJSON\(needs\.([\w-]+)\.outputs\.([\w-]+)\), '([^']+)'\)$/.exec(t);
        if (m) {
            const list = JSON.parse((outputs[m[2]] ?? {})[m[3]] ?? 'null');
            if (!Array.isArray(list)) throw new Error(`not a JSON list: ${m[2]}.${m[3]}`);
            return (m[1] === '!') !== list.includes(m[4]);
        }
        m = /^inputs\.([\w-]+) == '([^']*)'$/.exec(t);
        if (m) return inputs[m[1]] === m[2];
        m = /^needs\.([\w-]+)\.outputs\.([\w-]+) == '([^']*)'$/.exec(t);
        if (m) return (outputs[m[1]] ?? {})[m[2]] === m[3];
        throw new Error(`unsupported condition term: ${t}`);
    };
    return cond.split(' && ').every(term);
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
const ALL_PLAN_LEGS = [...require('../schedule-node-contract.cjs').REQUIRED];
function simulate(j1Disposition, { cancelled = false, planLegs = ALL_PLAN_LEGS, unproven = {} } = {}) {
    const jobs = jobsOf(read('nightly-node.yml'));
    const order = runOrder(jobs);
    const outputs = { [ISSUER]: { admitted: 'true', run_mode: 'full-once', plan_legs: JSON.stringify(planLegs) } };
    const ran = [];
    for (const name of order) {
        if (!evaluate(jobs[name].if, { cancelled, inputs: { mode: 'full-once' }, outputs })) continue;
        ran.push(name);
        const disposition = name === 'coaching-j1' ? j1Disposition : unproven[name] ?? cleanFailure(name);
        const proof = legProof({ kind: kindOf(name), binding: bindingFor(name), testStep: 'failure',
            bytes: Buffer.from(JSON.stringify(disposition)) });
        outputs[name] = { next_safe: proof.nextSafe ? 'true' : 'false' };
    }
    return { order, ran, outputs };
}

test('end-to-end: J1 fails but proves cleanup → J1.e and every later leg still run', () => {
    const { order, ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD', 'J1.c': 'HOLD', 'J1.d': 'HOLD' } });
    assert.deepEqual(ran, order);
    assert.equal(ran.length, 17);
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

test('end-to-end, subset plan: J1 unproven stops a selected later leg; with J1 unselected the same leg runs', () => {
    const unproven = { admitted: true, executed: false, reason: 'coaching-launched-without-exact-proof', stop: true, binding: BIND };
    const withJ1 = simulate(unproven, { planLegs: ['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J4.a'] });
    assert.deepEqual(withJ1.ran, ['coaching-j1']);
    const j4Only = simulate(unproven, { planLegs: ['J4.a'] });
    assert.deepEqual(j4Only.ran, ['ordinary-j4-a'], 'an unselected job never runs and never gates');
});

test('end-to-end: an ordinary leg that leaves cleanup unproven stops the rest of its lane and J6; the other lanes finish', () => {
    // Real legProof over a disposition with no cleanup proof: the ordinary child's own receipt says nothing was verified.
    const bad = { qualification: 'nightly-only', admitted: true, executed: true, cleanup: 'unverified',
        identity: { ...BIND, dispatchId: 'J5.b' }, legs: { 'J5.b': 'FAIL' } };
    assert.equal(legProof({ kind: 'ordinary', binding: bindingFor('ordinary-j5-b'), testStep: 'failure',
        bytes: Buffer.from(JSON.stringify(bad)) }).nextSafe, false, 'the fixture really is unsafe');
    const { ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J1.c': 'PASS', 'J1.d': 'PASS' } },
        { unproven: { 'ordinary-j5-b': bad } });
    const stopped = ['ordinary-j5-c', 'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c', 'ordinary-j6'];
    for (const n of stopped) assert.ok(!ran.includes(n), n);
    for (const n of [...LAYOUT_A.lanes.coaching, ...LAYOUT_A.lanes.stripe, 'ordinary-j5-b']) assert.ok(ran.includes(n), n);
});

test('run order: J6 runs after every other leg; each lane keeps its own order', () => {
    const { ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J1.c': 'PASS', 'J1.d': 'PASS' } });
    assert.equal(ran.at(-1), 'ordinary-j6');
    assert.deepEqual(ran.slice(0, 2), LAYOUT_A.prefix);
    for (const list of Object.values(LAYOUT_A.lanes)) assert.deepEqual(ran.filter(n => list.includes(n)), list);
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

// ---- PO 12-25 ("ALL NIGHTLY TESTS MUST RUN") and the review's two negative controls, over the real graph and the real producers ----
// Ordinary failure: an assertion fails, cleanup is proven, and every independent leg still executes. Unsafe cleanup: the
// dependent legs are refused, and the report says INVALID, naming each refused leg and the job that refused it.
const { runHostedCoaching } = require('../hosted-coaching-entry.cjs');
const { coachingPlan } = require('../hosted-coaching-plan.cjs');
const { withSettlement } = require('./settled-files.cjs');
const { createHash } = require('node:crypto');
const { selectionRecord } = require('../nightly-plan.cjs');
/** J1's disposition exactly as the real coaching producer writes it, from receipts where `edit` changes the launched files. */
async function realJ1Disposition(edit) {
    const repo = 'relativityE/speaksharp', workflow = '.github/workflows/nightly-node.yml', plan = coachingPlan('J1');
    const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_WORKFLOW_REF: `${repo}/${workflow}@refs/heads/main`,
        GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1',
        GITHUB_RUN_ID: RUN, GITHUB_SHA: O };
    const launch = async ({ reservation }) => {
        const files = new Map(Object.keys(DISPATCHES.find(d => d.id === 'J1').suites).map(suite => [`${suite}.receipt.json`,
            JSON.stringify({ suite, release: S, testStatus: 'failed', rows: [{ step: 'receipt content-free', verdict: 'PASS' },
                { step: 'product assertion', verdict: 'FAIL' },
                // One of J1.a's own authored product rows (regression-run.cjs observedAssertions): J1.a produced a verdict.
                ...(suite === 'open-mic-first-session' ? [{ step: 'filler "um" vs corpus', verdict: 'FAIL', evidence: { leg: 'J1.a' } }] : []),
                { step: 'run-owned cleanup', verdict: 'PASS' }] })]));
        edit(files);
        return { drained: true, executed: true, reservation, files };
    };
    const bytes = Buffer.from(JSON.stringify({ schema: 'nightly-coaching-reservation/v1', runId: RUN, attempt: 1, orchestrationSha: O,
        servedSha: S, slot: '2026-12-11T03:00:00Z', dispatch: 'J1', provider: plan.provider,
        providerGrant: plan.claudeLeg ? 'c88c231e-9362-46c3-bb30-5715005eb71a' : null, claudeLeg: plan.claudeLeg, requests: plan.requests,
        maxOwnedAccounts: 1 }));
    const ports = {
        readGithub: async () => ({ id: Number(RUN), run_attempt: 1, repository: { full_name: repo }, head_repository: { full_name: repo },
            event: 'schedule', head_branch: 'main', head_sha: O, path: workflow, status: 'in_progress', created_at: '2026-12-11T03:00:01Z' }),
        discoverServed: async () => ({ allowed: true, state: 'SERVED', releaseSha: S }), isAncestor: async () => true,
        readServedSha: async () => S, readAuthorization: async () => ({ bytes, pinnedDigest: createHash('sha256').update(bytes).digest('hex') }),
        reserve: async () => true, launchBrowser: launch, launchJ8: launch,
        settle: async ({ reservation, files }) => ({ reservation, files: withSettlement(files), telemetryVerified: true }),
    };
    const r = await runHostedCoaching({ env, checkoutSha: O, servedSha: S, dispatch: 'J1', ports });
    return { ...r, binding: BIND };
}
const DELETION_TEARDOWN = (edit = {}) => ({ schema: 'account-deletion-combined/v1', release: O, stackRun: `billing-local-stack-${RUN}-1`,
    result: 'NOT_PROVEN', stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED', ...edit });

test('G9 control, real producer: J1.a FAILs, J1.d is never reached (no receipt), cleanup proven → every one of the 17 jobs runs', async () => {
    const j1 = await realJ1Disposition(files => files.delete('returning-signout-j1d.receipt.json'));
    assert.equal(j1.stop, false, j1.reason);
    assert.deepEqual(j1.notReached, ['J1.d']);
    const { order, ran } = simulate(j1);
    assert.deepEqual(ran, order);
    assert.equal(ran.length, 17);
    // Before G9 the same receipts stopped the night after J1: the missing J1.d receipt was a run stop.
    const pre = { ...j1, stop: true };
    assert.deepEqual(simulate(pre).ran, ['coaching-j1']);
});

test('ordinary-failure control: J1.f/J7.d\'s stack fails to start but its teardown is proven → J2, J9.a and J6 still run', () => {
    const { ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD', 'J1.c': 'HOLD', 'J1.d': 'HOLD' } },
        { unproven: { 'sandbox-deletion': DELETION_TEARDOWN({ legs: { 'J1.f': 'NOT_PROVEN', 'J7.d': 'NOT_PROVEN' } }) } });
    for (const n of ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a', 'ordinary-j6']) assert.ok(ran.includes(n), n);
});

test('G8 control: J3.a refused before launch (bound) → J3.b, J8 and J6 still run; an unbound refusal stops its lane', () => {
    const j1 = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J1.c': 'PASS', 'J1.d': 'PASS' } };
    const early = { admitted: false, executed: false, stop: true, qualification: 'nightly-only', reason: 'coaching-run-grant-unverified',
        refusedBeforeLaunch: true, binding: BIND };
    const ok = simulate(j1, { unproven: { 'coaching-j3-a': early } });
    for (const n of ['coaching-j3-b', 'coaching-j8', 'ordinary-j6']) assert.ok(ok.ran.includes(n), n);
    const { binding: _b, ...unbound } = early;
    const stopped = simulate(j1, { unproven: { 'coaching-j3-a': unbound } });
    for (const n of ['coaching-j3-b', 'coaching-j8', 'ordinary-j6']) assert.ok(!stopped.ran.includes(n), n);
});

test('unsafe-cleanup control (#29 shape): J1.f/J7.d teardown not proven → J2, J9.a, J6 refused, and the report reads INVALID by name', () => {
    const j1 = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS', 'J1.c': 'PASS', 'J1.d': 'PASS' } };
    const bad = DELETION_TEARDOWN({ stackDestroyed: 'NOT_PROVEN' });
    assert.equal(legProof({ kind: 'sandbox-deletion', binding: bindingFor('sandbox-deletion'), testStep: 'failure',
        bytes: Buffer.from(JSON.stringify(bad)) }).nextSafe, false, 'the fixture really is unsafe');
    const { order, ran, outputs } = simulate(j1, { unproven: { 'sandbox-deletion': bad } });
    const refused = order.filter(n => !ran.includes(n));
    assert.deepEqual(refused, ['sandbox-j2', 'sandbox-j9-a', 'ordinary-j6']);
    // The report over that night: every leg that ran passed with proven cleanup, except J1.f/J7.d (held: teardown unproven).
    const plan = selectionRecord({ binding: { state: 'MATCH', servedSha: S }, checkoutSha: O, input: { runId: RUN, attempt: 1 } }).plan;
    const { receiptRowsForLeg } = require('../receipt-subtests.cjs');
    const legsOf = n => require('../nightly-job-gates.cjs').LEG_JOBS.find(j => j.job === n).legs;
    const SANDBOX = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
    const receipts = ran.flatMap(legsOf).map(id => ({ binding: BIND, id, scope: SANDBOX.has(id) ? 'stripe-test-mode-sandbox' : 'deployed-product',
        executed: true, outcome: SANDBOX.has(id) ? 'HOLD' : 'PASS', cleanupVerified: !SANDBOX.has(id), reason: 'named-browser-check-observed',
        product: 'PASS', telemetry: 'verified',
        ...(receiptRowsForLeg(id) ? { rows: Object.fromEntries(receiptRowsForLeg(id).map(r => [r, 'PASS'])) } : {}) }));
    const jobResults = Object.fromEntries(order.map(n => [n, ran.includes(n) ? 'success' : 'skipped']));
    const nextSafe = Object.fromEntries(Object.entries(outputs).filter(([n]) => n !== ISSUER).map(([n, o]) => [n, o.next_safe]));
    const sel = buildHostedNightlyReport({ binding: BIND, receipts, plan, jobResults, execution: { nextSafe } }).selection;
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid, [
        { leg: 'J1.f', reason: 'cleanup-unproven' },
        { leg: 'J2', reason: 'refused-predecessor-not-proven-safe', blockedBy: ['sandbox-deletion'] },
        { leg: 'J6', reason: 'refused-predecessor-not-proven-safe', blockedBy: ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a'] },
        { leg: 'J7.d', reason: 'cleanup-unproven' },
        { leg: 'J9.a', reason: 'refused-predecessor-not-proven-safe', blockedBy: ['sandbox-deletion', 'sandbox-j2'] },
    ]);
    assert.notEqual(sel.verdict, 'PASS');
});

module.exports = { jobsOf, callOutputsOf, guardFailures, layoutFailures };
