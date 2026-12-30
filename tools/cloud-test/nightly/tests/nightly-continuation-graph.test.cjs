'use strict';
// CI guard over the REAL nightly job graph. Continuation was fixed inside the old runner (#2133) and silently
// lost when the nightly moved to one GitHub job per leg: every successor used the implicit success(), so one
// stopped leg skipped all later legs. This test reads .github/workflows/nightly-node.yml itself.
// PO 12-25 09:55Z: "All 23 nightly legs must execute. If a leg cannot prove its cleanup, the later legs still run, the whole
// run is INVALID and never PASS, and the next run stays refused until recovery is proved." review: isolation by construction;
// fail closed only on the shared resource that is uncertain. So a leg job waits on exactly the proofs of the shared resources
// it cannot own (the Stripe lane's one test account), and on no other leg's proof: re-adding a cross-leg next_safe term on a
// production leg, or dropping a Stripe containment term, fails CI.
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

/** The reusable workflow's proof value must concatenate its jobs' outputs: exactly one job ran and said 'true'. */
const mappingOf = (output) => new RegExp(String.raw`^        value: \$\{\{ format\('\{0\}\{1\}', jobs\.([\w-]+)\.outputs\.${output}, jobs\.([\w-]+)\.outputs\.${output}\) \}\}$`, 'm');
function mappedJobs(text, output = 'next_safe') {
    const outputs = /^  workflow_call:\n    outputs:\n((?:      .*\n|        .*\n)+)/m.exec(text)?.[1] ?? '';
    const block = new RegExp(String.raw`^      ${output}:\n((?:        .*\n)+)`, 'm').exec(outputs);
    const m = block && mappingOf(output).exec(block[1]);
    return m ? [m[1], m[2]] : null;
}
/** Evaluate the mapping exactly as GitHub does: a skipped job's output is the empty string. */
function mappedValue(text, outputs, output = 'next_safe') {
    const [a, b] = mappedJobs(text, output);
    return `${outputs[a] ?? ''}${outputs[b] ?? ''}`;
}
/** A producing job: the proof output wired from its next-safe step, which runs the shared CLI unless cancelled. */
function producerFailures(text, job, output = 'next_safe') {
    const start = text.search(new RegExp(`^  ${job}:\\s*$`, 'm'));
    if (start < 0) return [`${job}: job missing`];
    const rest = text.slice(start + 1);
    const end = rest.search(/^  [a-z0-9][\w-]*:\s*$/m);
    const body = end < 0 ? rest : rest.slice(0, end);
    const f = [];
    if (!new RegExp(String.raw`^    outputs:\n(?:      [\w-]+: [^\n]+\n)*      ${output}: \$\{\{ steps\.next-safe\.outputs\.${output} \}\}$`, 'm').test(body))
        f.push(`${job}: outputs.${output} must come from steps.next-safe`);
    const step = /^      - name: [^\n]+\n        id: next-safe\n        if: \$\{\{ (!cancelled\(\)[^\n]*) \}\}\n(?:        env:\n(?:          [^\n]+\n)+)?        run: node tools\/cloud-test\/nightly\/next-safe-cli\.cjs [a-z-]+ "[^"\n]+" "\$\{\{ steps\.(test|stack_start)\.outcome \}\}"( "\$\{\{ steps\.stripe_account\.outcome \}\}")?$/m.exec(body);
    if (!step) f.push(`${job}: needs a final next-safe step running next-safe-cli.cjs on its credentialed step outcome`);
    else if (/always\(\)|\|\|/.test(step[1])) f.push(`${job}: next-safe step condition must not use always() or OR`);
    // A Stripe-lane job's skipped stack start proves no new effects only; its own clean precheck must go with it.
    else if ((step[2] === 'stack_start') !== (step[3] !== undefined))
        f.push(`${job}: a stack_start next-safe step must pass its own stripe_account precheck outcome, and only it`);
    return f;
}

const PLAN = 'fromJSON(needs.reviewed-browser-issuer.outputs.plan_legs)';
// G12 (Dec 25): J5.c's isolated checks run on their own disposable stack in their own job; it supplies checks, not a leg (J5.c's
// leg job is ordinary-j5-c), so it is never a gate for, or gated by, a leg job.
const CHECK_JOBS = new Set(['local-j5c-retention']);
const NOT_LEGS = new Set([REPORT, 'nightly-cleanup-writer', 'nightly-duration-gate', ...CHECK_JOBS]);
/** The deletion job alone is selected by either of its two legs, which a selection may launch one at a time. Written out here on purpose. */
const PAIR = `(contains(${PLAN}, 'J1.f') || contains(${PLAN}, 'J7.d'))`;
const ownTerm = (name, cond) => (name === 'sandbox-deletion' && (cond ?? '').includes(` && ${PAIR}`) ? PAIR : `contains(${PLAN}, '${selfLeg(cond)}')`);
/** The leg a job's own condition selects it by (Sam 12-17 plan gate), or null. */
const selfLeg = (cond) => {
    if ((cond ?? '').endsWith(` && ${PAIR}`)) return 'J1.f';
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

/**
 * The shared resources a leg job cannot own by construction, written out here (not read from nightly-job-gates.cjs) so an edit
 * to either side fails CI: job → [earlier job, the output of that job that proves the resource clean]. Every other leg owns
 * its own account or stack, so no other term may appear.
 */
const CONTAINMENT_A = Object.freeze({
    'sandbox-j2': [['sandbox-deletion', 'stripe_clean']],
    'sandbox-j9-a': [['sandbox-deletion', 'stripe_clean'], ['sandbox-j2', 'stripe_clean']],
});

function guardFailures(nodeText, readChild = read, containment = CONTAINMENT_A) {
    const jobs = jobsOf(nodeText);
    const failures = [];
    const legs = chainedLegs(jobs);
    if (legs.length === 0) failures.push('no chained legs found');
    const checked = new Set();
    for (const { name, cond } of legs) {
        const c = cond ?? '';
        if (!c.startsWith('!cancelled() && ')) failures.push(`${name}: must start with !cancelled()`);
        if (!c.includes("needs.reviewed-browser-issuer.outputs.admitted == 'true'"))
            failures.push(`${name}: must keep the issuer admission gate`);
        // Each shared-resource proof gates this job, either bare or behind the exact plan-selection term for that job's own
        // leg. The selection term is the ONLY permitted OR; nothing else may bypass a proof.
        const want = containment[name] ?? [];
        let rest = name === 'sandbox-deletion' ? c.replace(PAIR, 'OWN') : c;
        for (const [e, out] of want) {
            const bare = `needs.${e}.outputs.${out} == 'true'`;
            if (!c.includes(bare)) failures.push(`${name}: must require ${bare}`);
            const term = `(!${ownTerm(e, jobs[e]?.if)} || ${bare})`;
            if (c.includes(`|| ${bare}`) && !c.includes(term))
                failures.push(`${name}: the selection term for ${e} must use ${e}'s own leg`);
            rest = rest.split(term).join('SELECTED').split(bare).join('PROVEN');
        }
        // Any other leg's output in the condition is a cross-leg stop on a resource this leg does not share (G1-G6).
        for (const m of rest.matchAll(/needs\.([\w-]+)\.outputs\.([\w-]+)/g)) if (m[1] !== ISSUER)
            failures.push(`${name}: waits on ${m[1]}'s ${m[2]}, which proves nothing it shares: an ordinary failure there must never stop it`);
        if (/\bresult\b|\bsuccess\(\)|\balways\(\)|\|\|/.test(rest))
            failures.push(`${name}: a success()/result/always() path must not bypass its containment proof`);
        for (const [e, out] of want) {
            if (checked.has(`${e}:${out}`)) continue;
            checked.add(`${e}:${out}`);
            const p = jobs[e];
            if (!p) { failures.push(`${name}: predecessor ${e} is not a job`); continue; }
            if (!(jobs[name]?.needs ?? []).includes(e)) failures.push(`${name}: must wait on ${e} (needs) to read its ${out}`);
            const exposes = p.uses
                ? callOutputsOf(readChild(path.basename(p.uses))).includes(out)
                : p.outputs.includes(out);
            if (!exposes) { failures.push(`${e}: must expose a ${out} output for ${name}`); continue; }
            const childText = p.uses ? readChild(path.basename(p.uses)) : nodeText;
            const producers = p.uses ? mappedJobs(childText, out) : [e];
            if (!producers) failures.push(`${e}: ${out} must be format('{0}{1}', <one job>, <sibling>) with no OR`);
            for (const job of producers ?? []) for (const f of producerFailures(childText, job, out)) failures.push(`${e}/${f}`);
        }
    }
    return failures;
}

// ---- Layout A (PO 12-22 00:33Z, the review's go 01:22Z): J1 → J1.e, then three lanes side by side; J6 at the end of the coaching
// lane (PO 12-25, 60-minute limit: its own account and lock, no coaching request, so it needs no slot of its own) ----
// Written out here, not read from nightly-job-gates.cjs, so an edit to either the table or the workflow that changes the
// reviewed layout fails CI.
const LAYOUT_A = Object.freeze({
    prefix: ['coaching-j1', 'trial-j1-e'],
    // G10 (Dec 25): J1.c and J1.d on their own accounts, beside J1: they wait on nothing but the issuer.
    beside: ['ordinary-j1-c', 'ordinary-j1-d'],
    lanes: {
        coaching: ['coaching-j3-a', 'coaching-j3-b', 'coaching-j8', 'ordinary-j6'],
        ordinary: ['ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c',
            'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c'],
        stripe: ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a'],
    },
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
    const placed = [...LAYOUT_A.prefix, ...LAYOUT_A.beside, ...laneJobs()];
    const legs = legJobs(jobs);
    for (const n of placed) if (!legs.includes(n)) f.push(`dropped: ${n}`);
    for (const n of legs) if (!placed.includes(n)) f.push(`unplaced: ${n}`);
    const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
    LAYOUT_A.prefix.forEach((n, i) => {
        if (jobs[n] && !same(earlierOf(jobs, n), LAYOUT_A.prefix.slice(0, i))) f.push(`${n}: prefix order`);
    });
    for (const n of LAYOUT_A.beside) if (jobs[n] && earlierOf(jobs, n).length !== 0) f.push(`${n}: beside J1 waits on nothing but the issuer`);
    for (const [lane, list] of Object.entries(LAYOUT_A.lanes)) list.forEach((n, i) => {
        if (!jobs[n]) return;
        const got = earlierOf(jobs, n);
        for (const p of LAYOUT_A.prefix) if (!got.includes(p)) f.push(`${n}: must wait on ${p}`);
        for (const p of list.slice(0, i)) if (!got.includes(p)) f.push(`${n}: ${lane} lane order (must wait on ${p})`);
        for (const p of got) if (!LAYOUT_A.prefix.includes(p) && !list.slice(0, i).includes(p))
            f.push(`${n}: waits on ${p} outside its ${lane} lane`);
    });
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

test('every leg job waits on exactly its shared-resource proofs (the Stripe lane\'s), on no other leg\'s proof, with no success bypass', () => {
    assert.deepEqual(guardFailures(read('nightly-node.yml')), []);
    // The table the workflow is generated from names the same terms.
    const { CONTAINMENT } = require('../nightly-job-gates.cjs');
    assert.deepEqual(Object.fromEntries(Object.entries(CONTAINMENT).map(([j, t]) => [j, t.map(x => [x.from, x.output])])), CONTAINMENT_A);
});

test('the graph is layout A: J1 → J1.e, three lanes in their order, J6 last in the coaching lane, Stripe lane in its group', () => {
    assert.deepEqual(layoutFailures(read('nightly-node.yml')), []);
    const jobs = jobsOf(read('nightly-node.yml'));
    // Every leg (the first included) is selected by its own plan leg, and each leg job has a distinct one.
    const self = legJobs(jobs).map(n => selfLeg(jobs[n].if));
    assert.equal(self.length, 19);
    assert.equal(new Set(self).size, self.length);
    // The table the workflow is generated from is the same layout.
    const { LAYOUT } = require('../nightly-job-gates.cjs');
    assert.deepEqual(JSON.parse(JSON.stringify(LAYOUT)), JSON.parse(JSON.stringify(LAYOUT_A)));
});

test('negative controls: J6 overlapping J8, a dropped leg, a lane out of order, a lost J1.e wait, a cross-lane wait and a Stripe job outside its group are all rejected', () => {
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
    assert.ok(has(drop('ordinary-j6', 'coaching-j8'), 'ordinary-j6: coaching lane order (must wait on coaching-j8)'));
    assert.ok(has(add('ordinary-j6', 'ordinary-j7-c'), 'ordinary-j6: waits on ordinary-j7-c outside its coaching lane'));
    assert.ok(has(add('ordinary-j7-c', 'ordinary-j6'), 'ordinary-j7-c: waits on ordinary-j6 outside its ordinary lane'));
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

test('negative control: dropping a Stripe containment term, using another job\'s leg, an OR bypass, or re-adding a cross-leg stop is rejected', () => {
    const text = read('nightly-node.yml');
    const term = `(!${PAIR} || needs.sandbox-deletion.outputs.stripe_clean == 'true')`;
    const line = text.split('\n').find(l => l.startsWith('    if: ') && l.includes("'J9.a') && "));
    assert.ok(line && line.includes(term));
    const dropped = text.replace(line, line.replace(` && ${term}`, ''));
    assert.ok(guardFailures(dropped).some(x => x.includes("sandbox-j9-a: must require needs.sandbox-deletion.outputs.stripe_clean == 'true'")));
    // G5 back the old way: J2 waiting on J1.f/J7.d's whole teardown (its runner-local stack) instead of the shared account.
    const j2 = text.split('\n').find(l => l.startsWith('    if: ') && l.includes("'J2') && "));
    const stackGate = text.replace(j2, j2.replace('needs.sandbox-deletion.outputs.stripe_clean', 'needs.sandbox-deletion.outputs.next_safe'));
    assert.ok(guardFailures(stackGate).some(x => x.includes("sandbox-j2: must require needs.sandbox-deletion.outputs.stripe_clean == 'true'")));
    assert.ok(guardFailures(stackGate).some(x => x.includes("sandbox-j2: waits on sandbox-deletion's next_safe")));
    const wrongLeg = text.replace(line, line.replace(term, term.replace("'J1.f'", "'J2'")));
    assert.ok(guardFailures(wrongLeg).some(x => x.includes("must use sandbox-deletion's own leg")));
    // One of the pair alone would let the other leg's Stripe residue through when only that other leg was selected.
    for (const leg of ['J1.f', 'J7.d']) {
        const half = text.replace(line, line.replace(term, `(!contains(${PLAN}, '${leg}') || needs.sandbox-deletion.outputs.stripe_clean == 'true')`));
        assert.ok(guardFailures(half).some(x => x.includes("must use sandbox-deletion's own leg")), leg);
    }
    const extraOr = text.replace(line, line.replace(term, `${term} || needs.reviewed-browser-issuer.outputs.admitted == 'true'`));
    assert.ok(guardFailures(extraOr).some(x => x.includes('bypass')));
    // G4 back: J4.b stopped by J4.a's next_safe, although J4.a's account is not J4.b's.
    const j4b = text.split('\n').find(l => l.startsWith('    if: ') && l.includes("'J4.b')"));
    const cascade = text.replace(j4b, j4b.replace(/ \}\}$/, " && (!contains(fromJSON(needs.reviewed-browser-issuer.outputs.plan_legs), 'J4.a') || needs.ordinary-j4-a.outputs.next_safe == 'true') }}"));
    assert.ok(guardFailures(cascade).some(x => x.includes("ordinary-j4-b: waits on ordinary-j4-a's next_safe")));
    // G6 back: J6 stopped by J8's proof.
    const j6 = text.split('\n').find(l => l.startsWith('    if: ') && l.includes("'J6')"));
    const j6cascade = text.replace(j6, j6.replace(/ \}\}$/, " && needs.coaching-j8.outputs.next_safe == 'true' }}"));
    assert.ok(guardFailures(j6cascade).some(x => x.includes("ordinary-j6: waits on coaching-j8's next_safe")));
});

// A synthetic two-job graph where the second job does share a resource with the first, to check the proof rules themselves.
const SYN = Object.freeze({ 'trial-j1-e': [['coaching-j1', 'next_safe']] });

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
    const f = guardFailures(bad, read, SYN);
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
    assert.ok(guardFailures(bad, read, SYN).some(x => x.includes('bypass')));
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
    assert.ok(guardFailures(bad, read, SYN).some(x => x.includes('must expose a next_safe output')));
});

// ---- End-to-end over the real graph: a deliberately failed J1, evaluated with the workflow's own conditions ----
const { legProof, stripeProof } = require('../leg-proof.cjs');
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
        if (/^!\(.+\)$/.test(t)) return !term(t.slice(1));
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
    const dispositions = {};
    for (const name of order) {
        if (!evaluate(jobs[name].if, { cancelled, inputs: { mode: 'full-once' }, outputs })) continue;
        ran.push(name);
        const disposition = dispositions[name] = name === 'coaching-j1' ? j1Disposition : unproven[name] ?? cleanFailure(name);
        outputs[name] = proofOutputs(name, disposition);
    }
    return { order, ran, outputs, dispositions };
}
/** The outputs the job's own next-safe step would write, from the real shared proof over its disposition. */
function proofOutputs(name, disposition) {
    const proof = legProof({ kind: kindOf(name), binding: bindingFor(name), testStep: 'failure',
        bytes: Buffer.from(JSON.stringify(disposition)) });
    const stripe = stripeProof({ kind: kindOf(name), binding: bindingFor(name), testStep: 'failure',
        bytes: Buffer.from(JSON.stringify(disposition)) });
    return { next_safe: proof.nextSafe ? 'true' : 'false', ...(stripe ? { stripe_clean: stripe.stripeClean ? 'true' : 'false' } : {}) };
}

const { selectionRecord } = require('../nightly-plan.cjs');
const { receiptRowsForLeg } = require('../receipt-subtests.cjs');
const { LEG_JOBS } = require('../nightly-job-gates.cjs');
const legsOfJob = n => LEG_JOBS.find(j => j.job === n).legs;
const SANDBOX_LEGS = new Set(['J1.f', 'J2', 'J7.d', 'J9.a']);
/**
 * The report over a simulated night: every leg of a job that ran has an executed receipt (PASS with proven cleanup), except
 * the legs in `unprovenLegs` (HOLD, cleanup unproven); a job that did not run has none. GitHub's own job results and outputs.
 */
function nightSelection({ order, ran, outputs }, { unprovenLegs = [] } = {}) {
    const plan = selectionRecord({ binding: { state: 'MATCH', servedSha: S }, checkoutSha: O, input: { runId: RUN, attempt: 1 } }).plan;
    const receipts = ran.flatMap(legsOfJob).map(id => ({ binding: BIND, id,
        scope: SANDBOX_LEGS.has(id) ? 'stripe-test-mode-sandbox' : 'deployed-product', executed: true,
        outcome: unprovenLegs.includes(id) ? 'HOLD' : 'PASS', cleanupVerified: !unprovenLegs.includes(id),
        reason: 'named-browser-check-observed', product: 'PASS', telemetry: 'verified',
        ...(receiptRowsForLeg(id) ? { rows: Object.fromEntries(receiptRowsForLeg(id).map(r => [r, 'PASS'])) } : {}) }));
    const jobResults = Object.fromEntries(order.map(n => [n, ran.includes(n) ? 'success' : 'skipped']));
    const jobOutputs = Object.fromEntries(Object.entries(outputs).filter(([n]) => n !== ISSUER));
    const nextSafe = Object.fromEntries(Object.entries(jobOutputs).map(([n, o]) => [n, o.next_safe]));
    return buildHostedNightlyReport({ binding: BIND, receipts, plan, jobResults, execution: { nextSafe, outputs: jobOutputs } }).selection;
}
/** The cleanup record the protected writer would build for that night, and the next night's pre-claim answer over it. */
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const CLAIM = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-26T03:00:00Z', runId: RUN, attempt: 1, sourceSha: O, servedSha: S,
    policyDigest: 'c'.repeat(64) };
function nextNight({ ran, dispositions }, recovered = []) {
    const record = buildCleanupRecord({ claim: CLAIM, jobs: LEG_JOBS.map(({ job, legs }) => ({ legs, admitted: true, kind: kindOf(job),
        binding: bindingFor(job), jobResult: ran.includes(job) ? 'success' : 'skipped', testStep: ran.includes(job) ? 'failure' : '',
        bytes: ran.includes(job) ? Buffer.from(JSON.stringify(dispositions[job])) : null })) });
    const files = { 'occurrence/2026-12-26.json': CLAIM, 'cleanup/2026-12-26.json': record };
    for (const leg of recovered) files[`recovery/2026-12-26/${leg}.json`] = { schema: 'speaksharp-nightly-recovery/v1',
        slot: CLAIM.slot, runId: RUN, attempt: 1, sourceSha: O, servedSha: S, leg, outcome: 'cleared' };
    return { record, gate: priorCleanupAdmission({ baselineDate: '2026-12-20', files }) };
}

test('F1 end-to-end: J1 fails but proves cleanup (every other leg FAILs with verified cleanup too) → J1.e and every later leg still run', () => {
    const { order, ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD' } });
    assert.deepEqual(ran, order);
    assert.equal(ran.length, 19);
    assert.equal(ran.filter(n => !LAYOUT_A.beside.includes(n))[1], 'trial-j1-e');
});

test('end-to-end: J1 leaves cleanup unproven → J1.e and every later leg still run; the run reads INVALID for J1, never PASS', () => {
    const night = simulate({ admitted: true, executed: false, reason: 'coaching-launched-without-exact-proof',
        stop: true, binding: BIND });
    assert.deepEqual(night.ran, night.order);
    assert.equal(night.outputs['coaching-j1'].next_safe, 'false', 'J1 itself is still unproven');
    // G10: J1 owns J1.a and J1.b only; J1.c and J1.d ran on their own accounts and proved their own cleanup.
    const sel = nightSelection(night, { unprovenLegs: ['J1.a', 'J1.b'] });
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid.map(x => [x.leg, x.reason]), ['J1.a', 'J1.b'].map(l => [l, 'cleanup-unproven']));
    // And the next night stays refused until a bound recovery clears J1.a.
    const { gate } = nextNight(night);
    assert.equal(gate.admitted, false);
    assert.equal(gate.reason, 'nightly-prior-cleanup-unproven');
});

test('end-to-end, subset plan: J1 unproven no longer stops a selected later leg; with J1 unselected the same leg runs', () => {
    const unproven = { admitted: true, executed: false, reason: 'coaching-launched-without-exact-proof', stop: true, binding: BIND };
    const withJ1 = simulate(unproven, { planLegs: ['J1.a', 'J1.b', 'J1.c', 'J1.d', 'J4.a'] });
    assert.deepEqual(withJ1.ran, ['coaching-j1', ...LAYOUT_A.beside, 'ordinary-j4-a']);
    const j4Only = simulate(unproven, { planLegs: ['J4.a'] });
    assert.deepEqual(j4Only.ran, ['ordinary-j4-a'], 'an unselected job never runs and never gates');
});

test('F2 end-to-end: J4.a (its own account) leaves cleanup unproven → every later leg still runs, the run reads INVALID, the next night is refused', () => {
    // Real legProof over a disposition with no cleanup proof: the ordinary child's own receipt says nothing was verified.
    const bad = { qualification: 'nightly-only', admitted: true, executed: true, cleanup: 'unverified',
        identity: { ...BIND, dispatchId: 'J4.a' }, legs: { 'J4.a': 'FAIL' } };
    assert.equal(legProof({ kind: 'ordinary', binding: bindingFor('ordinary-j4-a'), testStep: 'failure',
        bytes: Buffer.from(JSON.stringify(bad)) }).nextSafe, false, 'the fixture really is unsafe');
    const night = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } },
        { unproven: { 'ordinary-j4-a': bad } });
    assert.deepEqual(night.ran, night.order, 'all 19 leg jobs execute');
    const sel = nightSelection(night, { unprovenLegs: ['J4.a'] });
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid, [{ leg: 'J4.a', reason: 'cleanup-unproven' }]);
    // G19 holds: the record reads J4.a unproven and every other leg complete; the next night is refused on J4.a alone,
    // and admitted once a recovery bound to this run, attempt and leg clears it.
    const { record, gate } = nextNight(night);
    assert.deepEqual(record.legs['J4.a'], { mayHaveLaunched: true, cleanup: 'unproven' });
    assert.ok(Object.entries(record.legs).filter(([l]) => l !== 'J4.a').every(([, v]) => v.cleanup === 'complete'));
    assert.deepEqual(gate, { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: '2026-12-26', leg: 'J4.a' });
    assert.equal(nextNight(night, ['J4.a']).gate.admitted, true);
});

test('run order: J6 runs after J8 at the end of the coaching lane; each lane keeps its own order', () => {
    const { ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false,
        binding: BIND, executedLegs: ['J1.a', 'J1.b'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } });
    assert.ok(ran.indexOf('ordinary-j6') > ran.indexOf('coaching-j8'));
    assert.deepEqual(require('../nightly-job-gates.cjs').needsFor('ordinary-j6'),
        [ISSUER, 'coaching-j1', 'trial-j1-e', 'coaching-j3-a', 'coaching-j3-b', 'coaching-j8']);
    assert.deepEqual(ran.filter(n => LAYOUT_A.prefix.includes(n)), LAYOUT_A.prefix);
    assert.deepEqual(ran.filter(n => LAYOUT_A.beside.includes(n)), LAYOUT_A.beside);
    for (const list of Object.values(LAYOUT_A.lanes)) assert.deepEqual(ran.filter(n => list.includes(n)), list);
});

test('end-to-end: a cancelled run starts no further leg', () => {
    const { ran } = simulate({ admitted: true, executed: true, stop: false, binding: BIND, legs: {} }, { cancelled: true });
    assert.deepEqual(ran, []);
});

test('reusable-workflow mapping: exactly one producing job decides; a skipped sibling is empty, never a bypass', () => {
    for (const [file, output] of [['nightly-ordinary-journey.yml', 'next_safe'], ['billing-local-stack-journey.yml', 'next_safe'],
        ['billing-local-stack-journey.yml', 'stripe_clean']]) {
        const text = read(file);
        const [a, b] = mappedJobs(text, output);
        const v = o => mappedValue(text, o, output);
        assert.equal(v({ [a]: 'true' }), 'true', `${file} ${output}: ${a} safe, ${b} skipped`);
        assert.equal(v({ [b]: 'true' }), 'true', `${file} ${output}: ${b} safe, ${a} skipped`);
        assert.notEqual(v({ [a]: 'false' }), 'true');
        assert.notEqual(v({}), 'true', 'both skipped');
        assert.notEqual(v({ [a]: 'true', [b]: 'false' }), 'true', 'one unsafe job is never outvoted');
        assert.notEqual(v({ [a]: 'true', [b]: 'true' }), 'true', 'two producers is not the expected shape');
        for (const job of [a, b]) assert.deepEqual(producerFailures(text, job, output), [], `${file} ${job} ${output}`);
    }
});

test('negative control (review, #2312): a Stripe-lane next-safe step without its own precheck outcome is rejected', () => {
    const text = read('billing-local-stack-journey.yml');
    for (const job of ['journey', 'deletion']) assert.deepEqual(producerFailures(text, job, 'stripe_clean'), [], job);
    const stripped = text.replaceAll(' "${{ steps.stripe_account.outcome }}"', '');
    for (const job of ['journey', 'deletion'])
        assert.match(producerFailures(stripped, job, 'stripe_clean').join('\n'), /must pass its own stripe_account precheck outcome/, job);
    const ordinary = read('nightly-ordinary-journey.yml');
    const [a] = mappedJobs(ordinary, 'next_safe');
    const added = ordinary.replace(/(next-safe-cli\.cjs [a-z-]+ "[^"\n]+" "\$\{\{ steps\.test\.outcome \}\}")$/m, '$1 "${{ steps.stripe_account.outcome }}"');
    assert.notEqual(added, ordinary);
    assert.ok(producerFailures(added, a).length > 0 || producerFailures(added, mappedJobs(ordinary, 'next_safe')[1]).length > 0,
        'a production leg never passes a Stripe precheck');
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
    const f = guardFailures(node, () => child, SYN);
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

test('G10 control, real producer: J1.a FAILs and J1 is forced to stop → J1.c and J1.d beside it still run on their own accounts', async () => {
    const j1 = await realJ1Disposition(() => {});
    assert.equal(j1.stop, false, j1.reason);
    assert.deepEqual(Object.keys(j1.legs).sort(), ['J1.a', 'J1.b'], 'J1 owns J1.a and J1.b only');
    const { order, ran } = simulate(j1);
    assert.deepEqual(ran, order);
    assert.equal(ran.length, 19);
    // A forced J1 stop leaves J1 unproven. That stops no other leg (Dec 25 run rule): they all run, J1.c and J1.d beside it on their
    // own accounts, and J1's own record stays unproven, so the run reads INVALID for J1 instead.
    const pre = simulate({ ...j1, stop: true });
    assert.deepEqual(pre.ran, pre.order);
    for (const n of LAYOUT_A.beside) assert.ok(pre.ran.includes(n), n);
    assert.equal(pre.outputs['coaching-j1'].next_safe, 'false');
});

test('ordinary-failure control: J1.f/J7.d\'s stack fails to start but its teardown is proven → J2, J9.a and J6 still run', () => {
    const { ran } = simulate({ admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD' } },
        { unproven: { 'sandbox-deletion': DELETION_TEARDOWN({ legs: { 'J1.f': 'NOT_PROVEN', 'J7.d': 'NOT_PROVEN' } }) } });
    for (const n of ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a', 'ordinary-j6']) assert.ok(ran.includes(n), n);
});

test('G8 control: J3.a refused before launch (bound) → J3.b, J8 and J6 still run; an unbound refusal runs them too but stays unproven', () => {
    const j1 = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } };
    const early = { admitted: false, executed: false, stop: true, qualification: 'nightly-only', reason: 'coaching-run-grant-unverified',
        refusedBeforeLaunch: true, binding: BIND };
    const ok = simulate(j1, { unproven: { 'coaching-j3-a': early } });
    for (const n of ['coaching-j3-b', 'coaching-j8', 'ordinary-j6']) assert.ok(ok.ran.includes(n), n);
    const { binding: _b, ...unbound } = early;
    const unboundNight = simulate(j1, { unproven: { 'coaching-j3-a': unbound } });
    for (const n of ['coaching-j3-b', 'coaching-j8', 'ordinary-j6']) assert.ok(unboundNight.ran.includes(n), n);
    assert.equal(unboundNight.outputs['coaching-j3-a'].next_safe, 'false', 'the unbound refusal itself proves nothing');
    assert.equal(nextNight(unboundNight).record.legs['J3.a'].cleanup, 'unproven');
});

// The combined receipt run 51690450753's J1.f/J7.d job wrote at 00:22:06 (deletion.log): the stack did not start (#29), the
// stop passed, destruction was not proven (identity missing), the account-wide Stripe residue check passed, no leg entered.
const RUN_29_RECEIPT = () => DELETION_TEARDOWN({ stackDestroyed: 'NOT_PROVEN', legs: { 'J1.f': 'NOT_PROVEN', 'J7.d': 'NOT_PROVEN' },
    resignupProof: 'NOT_PROVEN', accountRemoval: 'SCORED_FROM_PRE_TEARDOWN_DELETION_ONLY',
    defects: { run: ['journey_step_failed', 'receipt_shape', 'receipt_schema', 'stripe_mode', 'release_mismatch', 'stack_run_mismatch',
        'account_count', 'destruction_proof_missing'], 'J1.f': ['leg_account_count'], 'J7.d': ['leg_account_count'] } });
const J1_OK = () => ({ admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
    executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } });

test('F3 (#29 shape, G5): J1.f/J7.d\'s stack fails to start and its own receipt proves no Stripe residue → J2, J9.a and J6 run; the run reads INVALID for J1.f/J7.d and the next night stays refused', () => {
    const bad = RUN_29_RECEIPT();
    const proofArgs = { kind: 'sandbox-deletion', binding: bindingFor('sandbox-deletion'), testStep: 'failure', bytes: Buffer.from(JSON.stringify(bad)) };
    assert.equal(legProof(proofArgs).nextSafe, false, 'its own teardown really is unproven');
    assert.deepEqual(stripeProof(proofArgs), { stripeClean: true, reason: 'stripe-fixtures-removed' });
    const night = simulate(J1_OK(), { unproven: { 'sandbox-deletion': bad } });
    assert.deepEqual(night.ran, night.order, 'all 19 leg jobs execute');
    assert.equal(night.outputs['sandbox-deletion'].stripe_clean, 'true');
    const sel = nightSelection(night, { unprovenLegs: ['J1.f', 'J7.d'] });
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid, [{ leg: 'J1.f', reason: 'cleanup-unproven' }, { leg: 'J7.d', reason: 'cleanup-unproven' }]);
    // The stack's teardown is still unproven, so J1.f/J7.d's record refuses the next night until a bound recovery.
    const { record, gate } = nextNight(night);
    assert.deepEqual([record.legs['J1.f'].cleanup, record.legs['J7.d'].cleanup, record.legs.J2.cleanup, record.legs['J9.a'].cleanup],
        ['unproven', 'unproven', 'complete', 'complete']);
    assert.equal(gate.reason, 'nightly-prior-cleanup-unproven');
    assert.equal(nextNight(night, ['J1.f', 'J7.d']).gate.admitted, true);
});

test('F4: real Stripe residue left by J1.f/J7.d → J2 and J9.a refuse (shared account, fail closed), every other leg runs, the run reads INVALID naming it', () => {
    const residue = DELETION_TEARDOWN({ stripeFixturesRemoved: 'NOT_PROVEN', legs: { 'J1.f': 'NOT_PROVEN', 'J7.d': 'PASSED' } });
    const night = simulate(J1_OK(), { unproven: { 'sandbox-deletion': residue } });
    assert.deepEqual(night.order.filter(n => !night.ran.includes(n)), ['sandbox-j2', 'sandbox-j9-a']);
    const sel = nightSelection(night, { unprovenLegs: ['J1.f', 'J7.d'] });
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid, [
        { leg: 'J1.f', reason: 'cleanup-unproven' },
        { leg: 'J2', reason: 'refused-shared-stripe-not-proven-clean', blockedBy: ['sandbox-deletion'] },
        { leg: 'J7.d', reason: 'cleanup-unproven' },
        { leg: 'J9.a', reason: 'refused-shared-stripe-not-proven-clean', blockedBy: ['sandbox-deletion', 'sandbox-j2'] },
    ]);
    assert.notEqual(sel.verdict, 'PASS');
    // Residue left by J2 refuses J9.a alone.
    const j2Residue = { ...cleanFailure('sandbox-j2'), stripeFixturesRemoved: 'NOT_PROVEN' };
    const after = simulate(J1_OK(), { unproven: { 'sandbox-j2': j2Residue } });
    assert.deepEqual(after.order.filter(n => !after.ran.includes(n)), ['sandbox-j9-a']);
    // A Stripe proof from another run's stack, or a receipt that cannot be read, never counts as clean.
    for (const other of [DELETION_TEARDOWN({ stackRun: 'billing-local-stack-1-1' }), DELETION_TEARDOWN({ release: 'f'.repeat(40) })]) {
        const n = simulate(J1_OK(), { unproven: { 'sandbox-deletion': other } });
        assert.deepEqual(n.order.filter(x => !n.ran.includes(x)), ['sandbox-j2', 'sandbox-j9-a']);
    }
});

test('F5: J8\'s one shared account left unproven → J8.a, J8.b and J8.c fail closed together (INVALID); every other leg runs', () => {
    const j1 = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, binding: BIND,
        executedLegs: ['J1.a'], legs: { 'J1.a': 'PASS', 'J1.b': 'PASS' } };
    // The J8 producer's own stop: its parent cleanup or create journal is not proven (regression-run.cjs scoreJ8Runner).
    const j8 = { admitted: true, executed: true, qualification: 'nightly-only', stop: true, binding: BIND,
        reason: 'coaching-cleanup-unproven', executedLegs: ['J8.a'], legs: { 'J8.a': 'HOLD', 'J8.b': 'HOLD', 'J8.c': 'HOLD' } };
    const night = simulate(j1, { unproven: { 'coaching-j8': j8 } });
    assert.equal(night.outputs['coaching-j8'].next_safe, 'false');
    assert.deepEqual(night.ran, night.order, 'J6, the only job that waited on J8, now runs');
    const sel = nightSelection(night, { unprovenLegs: ['J8.a', 'J8.b', 'J8.c'] });
    assert.equal(sel.verdict, 'INVALID');
    assert.deepEqual(sel.invalid, ['J8.a', 'J8.b', 'J8.c'].map(leg => ({ leg, reason: 'cleanup-unproven' })));
    const { record } = nextNight(night);
    for (const l of ['J8.a', 'J8.b', 'J8.c']) assert.equal(record.legs[l].cleanup, 'unproven', l);
});

module.exports = { jobsOf, callOutputsOf, guardFailures, layoutFailures };
