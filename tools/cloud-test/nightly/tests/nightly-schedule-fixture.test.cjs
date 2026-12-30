"use strict";
// Full schedule fixture (Sam, 12-13). Evaluates the real nightly-node.yml job conditions for a scheduled event with
// blank manual inputs: nothing runs unless NIGHTLY_SCHEDULE_RUN is enabled and the issuer admits; when it does, all 17
// children, the report and the cleanup writer run and all 23 rows are owned; a disabled or refused run starts no child
// and no writer. The issuer refuses a scheduled run without a reviewed standing scope before any claim.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { WRITER_JOBS } = require('../nightly-cleanup-writer-cli.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { additionalScopeRefusal, scheduleRefusal } = require('../prepare-hosted-browser-admission.cjs');
const { execFileSync } = require('node:child_process');
const os = require('node:os');

const YML = fs.readFileSync(path.resolve(__dirname, '../../../../.github/workflows/nightly-node.yml'), 'utf8');
const ISSUER = 'reviewed-browser-issuer';

function jobsOf(text) {
    const lines = text.split('\n');
    const jobs = {};
    let cur = null, inNeeds = false;
    for (const line of lines.slice(lines.indexOf('jobs:') + 1)) {
        const j = /^  ([a-z0-9][\w-]*):\s*$/.exec(line);
        if (j) { cur = jobs[j[1]] = { needs: [], if: null }; inNeeds = false; continue; }
        if (!cur) continue;
        let m = /^    needs: \[([^\]]*)\]\s*$/.exec(line);
        if (m) { cur.needs = m[1].split(',').map(s => s.trim()).filter(Boolean); continue; }
        if (/^    needs:\s*$/.test(line)) { inNeeds = true; continue; }
        m = inNeeds && /^      - ([\w-]+)\s*$/.exec(line);
        if (m) { cur.needs.push(m[1]); continue; }
        if (/^    \S/.test(line)) inNeeds = false;
        m = /^    if: \$\{\{ (.+) \}\}\s*$/.exec(line);
        if (m) cur.if = m[1];
    }
    return jobs;
}

/** Evaluates exactly the terms nightly-node.yml uses; an unknown term throws rather than guessing. */
function evaluate(expr, ctx) {
    const s = expr.trim();
    const split = (str, op) => {
        const parts = []; let depth = 0, start = 0;
        for (let i = 0; i < str.length; i++) {
            if (str[i] === '(') depth++;
            else if (str[i] === ')') depth--;
            else if (depth === 0 && str.startsWith(op, i)) { parts.push(str.slice(start, i)); start = i + op.length; i += op.length - 1; }
        }
        parts.push(str.slice(start));
        return parts.map(p => p.trim());
    };
    const ors = split(s, ' || ');
    if (ors.length > 1) return ors.some(p => evaluate(p, ctx));
    const ands = split(s, ' && ');
    if (ands.length > 1) return ands.every(p => evaluate(p, ctx));
    if (s.startsWith('(') && s.endsWith(')')) return evaluate(s.slice(1, -1), ctx);
    if (s.startsWith('!(') && s.endsWith(')')) return !evaluate(s.slice(1), ctx);
    if (s === 'always()') return true;
    if (s === '!cancelled()') return true;
    if (s === 'false') return false;
    if (s === 'github.ref_protected') return true;
    // The reviewed plan's leg list (Sam 12-17): contains(fromJSON(<output>), '<leg>'), optionally negated.
    let c = /^(!?)contains\(fromJSON\(([\w.-]+)\), '([^']+)'\)$/.exec(s);
    if (c) {
        const raw = lookup(c[2], ctx);
        const list = JSON.parse(raw === '' ? 'null' : raw); // GitHub fromJSON('') fails the job: never treat it as empty
        if (!Array.isArray(list)) throw new Error(`plan_legs is not a JSON list: ${raw}`);
        return (c[1] === '!') !== list.includes(c[3]);
    }
    // GitHub expression string equality ignores case ('ENABLED' == 'enabled' is true).
    let m = /^([\w.-]+) == '([^']*)'$/.exec(s);
    if (m) return String(lookup(m[1], ctx)).toLowerCase() === m[2].toLowerCase();
    throw new Error(`unsupported term: ${s}`);
}
function lookup(ref, ctx) {
    const fixed = { 'github.repository': 'relativityE/speaksharp', 'github.ref': 'refs/heads/main', 'github.run_attempt': '1' };
    if (ref in fixed) return fixed[ref];
    if (ref === 'github.event_name') return ctx.event;
    let m = /^inputs\.([\w-]+)$/.exec(ref);
    if (m) return ctx.inputs[m[1]] ?? '';
    m = /^vars\.([\w-]+)$/.exec(ref);
    if (m) return ctx.vars[m[1]] ?? '';
    m = /^needs\.([\w-]+)\.outputs\.([\w-]+)$/.exec(ref);
    if (m) return ctx.outputs[m[1]]?.[m[2]] ?? '';
    m = /^needs\.([\w-]+)\.result$/.exec(ref);
    if (m) return ctx.results[m[1]] ?? '';
    throw new Error(`unsupported reference: ${ref}`);
}

/** Simulate one run: the issuer admits or refuses (its real exact-case schedule check first); every child proves next_safe. */
function simulate({ event, inputs = {}, vars = {}, issuerAdmits = true, planLegs = [...REQUIRED], unsafe = [], stripeDirty = [] }) {
    issuerAdmits = issuerAdmits && !scheduleRefusal({ GITHUB_EVENT_NAME: event, NIGHTLY_SCHEDULE_RUN: vars.NIGHTLY_SCHEDULE_RUN });
    const jobs = jobsOf(YML);
    const ctx = { event, inputs, vars, outputs: {}, results: {} };
    const ran = [];
    const pending = Object.keys(jobs);
    for (let guard = 0; pending.length && guard < 100; guard++) {
        const name = pending.find(n => jobs[n].needs.every(d => d in ctx.results));
        if (!name) break;
        pending.splice(pending.indexOf(name), 1);
        if (!jobs[name].if || !evaluate(jobs[name].if, ctx)) { ctx.results[name] = 'skipped'; continue; }
        ran.push(name);
        if (name === ISSUER) {
            ctx.results[name] = issuerAdmits ? 'success' : 'failure';
            ctx.outputs[name] = issuerAdmits ? { admitted: 'true', run_mode: 'full-once', plan_legs: JSON.stringify(planLegs) } : {};
        } else {
            ctx.results[name] = 'success';
            ctx.outputs[name] = { next_safe: unsafe.includes(name) ? 'false' : 'true', test_step: 'success',
                ...(name.startsWith('sandbox-') ? { stripe_clean: stripeDirty.includes(name) ? 'false' : 'true' } : {}) };
        }
    }
    return { ran, jobs };
}
const CHILDREN = WRITER_JOBS.map(j => j.job);
const AFTER = ['nightly-journey-report', 'nightly-cleanup-writer'];
// Cut (c): the one helper job. It holds no credential, starts only after the issuer admitted, and nothing waits on it.
const HELPERS = ['playwright-cache-warm'];
// The time limit: one job after the report and the writer, run whenever both are, reading GitHub's times and writing nothing.
const GATE = 'nightly-duration-gate';
// G12: J5.c's isolated checks on their own disposable stack. A check job, not a leg: only the report reads it.
const CHECKS = ['local-j5c-retention'];
const isChild = n => n !== ISSUER && !AFTER.includes(n) && !HELPERS.includes(n) && n !== GATE && !CHECKS.includes(n);

test('enabled schedule with blank manual inputs: issuer, all 17 children, report and writer run; 23 rows owned', () => {
    const { ran, jobs } = simulate({ event: 'schedule', inputs: {}, vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' } });
    assert.deepEqual(ran.filter(isChild).sort(), [...CHILDREN].sort());
    assert.ok(ran.includes(ISSUER) && AFTER.every(n => ran.includes(n)) && HELPERS.every(n => ran.includes(n)), ran.join(','));
    assert.ok(CHECKS.every(n => ran.includes(n)), ran.join(','));
    assert.ok(!ran.includes('preflight') && !ran.includes('weekly-billing-single-account'));
    // The report and the writer each wait for every child, and the children own exactly the 23 required rows.
    assert.deepEqual([...jobs['nightly-journey-report'].needs].sort(), [ISSUER, ...CHILDREN, ...CHECKS].sort());
    assert.deepEqual([...jobs['nightly-cleanup-writer'].needs].sort(), [ISSUER, ...CHILDREN].sort());
    assert.ok(ran.includes(GATE), ran.join(','));
    assert.deepEqual(jobs[GATE].needs, [ISSUER, ...AFTER]);
    assert.deepEqual(WRITER_JOBS.flatMap(j => j.legs).sort(), [...REQUIRED].sort());
});

test('J4.a-only plan: only ordinary-j4-a launches; the report and the cleanup writer still run', () => {
    const { ran } = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: ['J4.a'] });
    assert.deepEqual(ran.filter(isChild), ['ordinary-j4-a']);
    assert.ok(AFTER.every(n => ran.includes(n)), ran.join(','));
});

test('subset plan: a selected production job with no next_safe stops no later job; a Stripe job still stops on its lane; unselected ones never gate', () => {
    const plan = ['J3.a', 'J4.a', 'J5.a'];
    assert.deepEqual(simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: plan }).ran
        .filter(isChild), ['coaching-j3-a', 'ordinary-j4-a', 'ordinary-j5-a']);
    // PO 12-25: J4.a's unproven cleanup no longer stops J5.a (its own account); the run reads INVALID for J4.a instead.
    const unsafe = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: plan, unsafe: ['ordinary-j4-a'] });
    assert.deepEqual(unsafe.ran.filter(isChild), ['coaching-j3-a', 'ordinary-j4-a', 'ordinary-j5-a']);
    assert.ok(AFTER.every(n => unsafe.ran.includes(n)), 'report and cleanup still run');
    assert.ok(unsafe.ran.includes(GATE), 'the time limit is judged too');
    // The shared Stripe account: J1.f/J7.d's stack unproven alone no longer refuses J2 (G5); Stripe residue still does.
    const stack = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: ['J1.f', 'J7.d', 'J2'], unsafe: ['sandbox-deletion'] });
    assert.deepEqual(stack.ran.filter(isChild), ['sandbox-deletion', 'sandbox-j2']);
    const stripe = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: ['J1.f', 'J7.d', 'J2'],
        unsafe: ['sandbox-deletion'], stripeDirty: ['sandbox-deletion'] });
    assert.deepEqual(stripe.ran.filter(isChild), ['sandbox-deletion']);
    // Either deletion leg alone starts the deletion job, and its Stripe residue alone still refuses the next Stripe job.
    for (const leg of ['J1.f', 'J7.d']) {
        const one = (over) => simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: [leg, 'J2'], ...over }).ran.filter(isChild);
        assert.deepEqual(one({}), ['sandbox-deletion', 'sandbox-j2'], leg);
        assert.deepEqual(one({ stripeDirty: ['sandbox-deletion'] }), ['sandbox-deletion'], leg);
    }
    const del = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, planLegs: ['J1.e', 'J1.f', 'J7.d'] });
    assert.deepEqual(del.ran.filter(isChild), ['trial-j1-e', 'sandbox-deletion']);
});

test('full plan: an unsafe job stops no other job; Stripe residue stops only the later Stripe jobs', () => {
    for (const first of ['coaching-j1', 'trial-j1-e', 'coaching-j3-a', 'ordinary-j4-a', 'ordinary-j5-b', 'coaching-j8', 'ordinary-j7-c',
        'sandbox-deletion', 'sandbox-j2']) {
        const kids = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, unsafe: [first] }).ran.filter(isChild);
        assert.deepEqual([...kids].sort(), [...CHILDREN].sort(), first);
    }
    const stripe = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, stripeDirty: ['sandbox-deletion'] }).ran
        .filter(isChild);
    assert.deepEqual([...stripe].sort(), CHILDREN.filter(n => !['sandbox-j2', 'sandbox-j9-a'].includes(n)).sort());
    const j2 = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, stripeDirty: ['sandbox-j2'] }).ran.filter(isChild);
    assert.deepEqual([...j2].sort(), CHILDREN.filter(n => n !== 'sandbox-j9-a').sort());
});

test('every leg job\'s needs and if are exactly the shared plan gate (nightly-job-gates.cjs)', () => {
    const { needsFor, gateFor, LEG_JOBS } = require('../nightly-job-gates.cjs');
    const jobs = jobsOf(YML);
    assert.deepEqual(LEG_JOBS.map(j => j.job), CHILDREN);
    for (const { job } of LEG_JOBS) {
        assert.deepEqual(jobs[job].needs, needsFor(job), job);
        assert.equal(jobs[job].if, gateFor(job), job);
    }
});

test('the report gets the plan digest and GitHub\'s job results, and its last step is red unless the verdict is PASS', () => {
    const start = YML.indexOf('\n  nightly-journey-report:\n');
    const body = YML.slice(start, YML.indexOf('\n  nightly-cleanup-writer:\n'));
    assert.ok(start > 0 && body.length > 0);
    assert.match(body, /^          NIGHTLY_PLAN_DIGEST: \$\{\{ needs\.reviewed-browser-issuer\.outputs\.plan_digest \}\}$/m);
    assert.match(body, /^          NIGHTLY_NEEDS: \$\{\{ toJSON\(needs\) \}\}$/m);
    const verdict = body.slice(body.indexOf('- name: Nightly verdict for the selected checks'));
    assert.ok(body.indexOf('upload-artifact') < body.indexOf('- name: Nightly verdict'), 'published before it is judged');
    assert.match(verdict, /if \[ "\$verdict" != "PASS" \]; then\n\s+echo "::error::[^\n]+\n\s+exit 1\n/);
    // The cleanup writer never waits on the report, so a red verdict cannot stop cleanup.
    assert.equal(jobsOf(YML)['nightly-cleanup-writer'].needs.includes('nightly-journey-report'), false);
});

test('cut (c) cache helper: admitted runs only, no credential, and no leg, report or writer waits on it', () => {
    const jobs = jobsOf(YML);
    assert.deepEqual(Object.keys(jobs).filter(n => !isChild(n) && n !== ISSUER && !AFTER.includes(n) && n !== GATE &&
        !CHECKS.includes(n) && !['preflight', 'weekly-billing-single-account'].includes(n)), HELPERS);
    const body = YML.slice(YML.indexOf('\n  playwright-cache-warm:\n'), YML.indexOf('\n  coaching-j1:\n'));
    assert.deepEqual(jobs['playwright-cache-warm'].needs, [ISSUER]);
    assert.equal(jobs['playwright-cache-warm'].if,
        "needs.reviewed-browser-issuer.outputs.run_mode == 'full-once' && needs.reviewed-browser-issuer.outputs.admitted == 'true'");
    assert.doesNotMatch(body, /secrets\.|^    environment:|contents: write|actions: read|GH_TOKEN/m);
    assert.match(body, /^    permissions:\n      contents: read\n    steps:/m);
    assert.match(body, /^          playwright-cache: 'warm'$/m);
    for (const [name, job] of Object.entries(jobs)) assert.ok(!job.needs.includes('playwright-cache-warm'), name);
    // Only this helper may warm; every credentialed setup restores and never writes.
    for (const f of ['nightly-node.yml', 'nightly-ordinary-journey.yml', 'billing-local-stack-journey.yml',
        'nightly-local-retention-stack.yml']) {
        const text = fs.readFileSync(path.resolve(__dirname, '../../../../.github/workflows', f), 'utf8');
        const modes = [...text.matchAll(/^ +playwright-cache: '([a-z]+)'$/gm)].map(m => m[1]);
        assert.deepEqual(modes.filter(m => m !== 'restore'), f === 'nightly-node.yml' ? ['warm'] : [], f);
        assert.doesNotMatch(text, /actions\/cache(\/save)?@/, f);
    }
    // Negative controls: a refused issuer starts no helper; a leg that waited on it would be caught above.
    assert.deepEqual(simulate({ event: 'schedule', vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' }, issuerAdmits: false }).ran, [ISSUER]);
    const waited = YML.replace('    needs: [reviewed-browser-issuer, coaching-j1, trial-j1-e, sandbox-deletion]\n',
        '    needs: [reviewed-browser-issuer, coaching-j1, trial-j1-e, sandbox-deletion, playwright-cache-warm]\n');
    assert.notEqual(waited, YML);
    assert.ok(Object.entries(jobsOf(waited)).some(([, j]) => j.needs.includes('playwright-cache-warm')));
});

test('schedule while disabled (unset, empty or any other value): nothing runs at all', () => {
    for (const value of [undefined, '', 'disabled', 'true']) {
        const { ran } = simulate({ event: 'schedule', vars: value === undefined ? {} : { NIGHTLY_SCHEDULE_RUN: value } });
        assert.deepEqual(ran, [], String(value));
    }
});

test('mixed case passes GitHub\'s case-insensitive gate, but the issuer refuses it: no child, report or writer', () => {
    for (const value of ['ENABLED', 'Enabled', 'eNaBlEd']) {
        const { ran } = simulate({ event: 'schedule', vars: { NIGHTLY_SCHEDULE_RUN: value } });
        assert.deepEqual(ran, [ISSUER], value);
        assert.equal(scheduleRefusal({ GITHUB_EVENT_NAME: 'schedule', NIGHTLY_SCHEDULE_RUN: value }), 'nightly-schedule-disabled');
    }
    assert.equal(scheduleRefusal({ GITHUB_EVENT_NAME: 'schedule', NIGHTLY_SCHEDULE_RUN: 'enabled' }), null);
    assert.equal(scheduleRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch' }), null);
    assert.match(YML, /^          NIGHTLY_SCHEDULE_RUN: \$\{\{ vars\.NIGHTLY_SCHEDULE_RUN \}\}$/m);
});

test('schedule enabled but the issuer refuses: no child, no report and no cleanup writer', () => {
    const { ran } = simulate({ event: 'schedule', vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' }, issuerAdmits: false });
    assert.deepEqual(ran, [ISSUER]);
});

test('manual dispatch is unchanged: preflight runs only preflight; full-once runs the chain whatever the schedule var', () => {
    assert.deepEqual(simulate({ event: 'workflow_dispatch', inputs: { mode: 'preflight' } }).ran, ['preflight']);
    const full = simulate({ event: 'workflow_dispatch', inputs: { mode: 'full-once' }, vars: {} }).ran;
    assert.ok(full.includes(ISSUER) && CHILDREN.every(c => full.includes(c)) && AFTER.every(n => full.includes(n)));
    // Negative control: the schedule var alone never starts a manual run that did not ask for full-once.
    assert.deepEqual(simulate({ event: 'workflow_dispatch', inputs: { mode: 'preflight' },
        vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' } }).ran, ['preflight']);
});

test('children run only on the issuer run_mode, which is emitted last, after the confirmed claim', () => {
    const { jobs } = simulate({ event: 'schedule', vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' } });
    for (const n of [...CHILDREN, ...AFTER])
        assert.match(jobs[n].if, /needs\.reviewed-browser-issuer\.outputs\.run_mode == 'full-once'/, n);
    const step = YML.slice(YML.indexOf('        id: issue\n'), YML.indexOf('      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6', YML.indexOf('        id: issue\n')));
    const outputs = [...step.matchAll(/echo "([a-z_]+)=/g)].map(m => m[1]);
    assert.equal(outputs.at(-1), 'run_mode');
    assert.ok(outputs.indexOf('state_commit') < outputs.indexOf('run_mode'));
    assert.ok(step.indexOf('prepare-hosted-browser-admission.cjs') < step.indexOf('run_mode='));
});

test('a scheduled run without a reviewed standing scope digest is refused before any claim', () => {
    assert.equal(additionalScopeRefusal('schedule', undefined), 'nightly-parent-additional-scope-required');
    assert.equal(additionalScopeRefusal('schedule', ''), 'nightly-parent-additional-scope-required');
    assert.equal(additionalScopeRefusal('workflow_dispatch', ''), 'nightly-parent-manual-additional-scope-required');
    assert.equal(additionalScopeRefusal('schedule', 'e'.repeat(64)), null);
    const src = fs.readFileSync(path.resolve(__dirname, '../prepare-hosted-browser-admission.cjs'), 'utf8');
    assert.ok(src.indexOf('additionalScopeRefusal(seen.occurrence.name') < src.indexOf('admitAfterPriorCleanup({api,env})'));
    assert.ok(src.indexOf('admitAfterPriorCleanup({api,env})') < src.indexOf('await prepareBrowserAuthority('));
});

/** The issuer step's real shell, with only the issuer command replaced by a stub that prints `stdout` and exits `rc`. */
function runIssuerStep({ stdout, rc }) {
    const start = YML.indexOf('        id: issue\n');
    const block = YML.slice(YML.indexOf('        run: |\n', start) + '        run: |\n'.length,
        YML.indexOf('      - uses: actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f # v6', start));
    const script = block.split('\n').map(l => l.slice(10)).join('\n');
    const cmd = 'node tools/cloud-test/nightly/prepare-hosted-browser-admission.cjs';
    assert.equal(script.split(cmd).length, 2, 'the step runs the issuer exactly once');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issuer-step-'));
    try {
        const stub = path.join(dir, 'stub.sh');
        fs.writeFileSync(stub, `#!/bin/bash\nprintf '%s' '${stdout}'\nexit ${rc}\n`, { mode: 0o755 });
        const env = { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
            GITHUB_OUTPUT: path.join(dir, 'output') };
        fs.writeFileSync(env.GITHUB_STEP_SUMMARY, ''); fs.writeFileSync(env.GITHUB_OUTPUT, '');
        let status = 0, stdoutText = '';
        try { stdoutText = execFileSync('bash', ['-c', script.replace(cmd, JSON.stringify(stub))], { env, encoding: 'utf8' }); }
        catch (e) { status = e.status; stdoutText = e.stdout; }
        return { status, stdout: stdoutText, summary: fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
            output: fs.readFileSync(env.GITHUB_OUTPUT, 'utf8') };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a refused issuer writes its reason to the step summary, fails the step, and emits no run_mode', () => {
    const r = runIssuerStep({ stdout: '{"admitted":false,"reason":"nightly-prior-cleanup-unproven"}', rc: 78 });
    assert.equal(r.status, 78);
    assert.match(r.summary, /^### Nightly admission refused: nightly-prior-cleanup-unproven$/m);
    assert.match(r.summary, /No journey ran in this run\./);
    assert.match(r.stdout, /::error::Nightly admission refused: nightly-prior-cleanup-unproven/);
    assert.doesNotMatch(r.output, /run_mode|admitted/);
    // An unsafe or missing reason is never echoed into the summary; the exit code stands in.
    const odd = runIssuerStep({ stdout: '{"reason":"<b>x</b>"}', rc: 78 });
    assert.match(odd.summary, /^### Nightly admission refused: issuer-exit-78$/m);
    assert.doesNotMatch(odd.summary, /<b>/);
});
