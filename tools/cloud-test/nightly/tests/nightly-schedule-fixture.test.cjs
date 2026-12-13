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
const { additionalScopeRefusal } = require('../prepare-hosted-browser-admission.cjs');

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
    if (s === 'always()') return true;
    if (s === '!cancelled()') return true;
    if (s === 'false') return false;
    if (s === 'github.ref_protected') return true;
    let m = /^([\w.-]+) == '([^']*)'$/.exec(s);
    if (m) return lookup(m[1], ctx) === m[2];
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

/** Simulate one run: the issuer admits or refuses; every child that runs proves next_safe. */
function simulate({ event, inputs = {}, vars = {}, issuerAdmits = true }) {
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
            ctx.outputs[name] = issuerAdmits ? { admitted: 'true', run_mode: 'full-once' } : {};
        } else {
            ctx.results[name] = 'success';
            ctx.outputs[name] = { next_safe: 'true', test_step: 'success' };
        }
    }
    return { ran, jobs };
}
const CHILDREN = WRITER_JOBS.map(j => j.job);
const AFTER = ['nightly-journey-report', 'nightly-cleanup-writer'];

test('enabled schedule with blank manual inputs: issuer, all 17 children, report and writer run; 23 rows owned', () => {
    const { ran, jobs } = simulate({ event: 'schedule', inputs: {}, vars: { NIGHTLY_SCHEDULE_RUN: 'enabled' } });
    assert.deepEqual(ran.filter(n => n !== ISSUER && !AFTER.includes(n)).sort(), [...CHILDREN].sort());
    assert.ok(ran.includes(ISSUER) && AFTER.every(n => ran.includes(n)), ran.join(','));
    assert.ok(!ran.includes('preflight') && !ran.includes('weekly-billing-single-account'));
    // The report and the writer each wait for every child, and the children own exactly the 23 required rows.
    for (const n of AFTER) assert.deepEqual([...jobs[n].needs].sort(), [ISSUER, ...CHILDREN].sort(), n);
    assert.deepEqual(WRITER_JOBS.flatMap(j => j.legs).sort(), [...REQUIRED].sort());
});

test('schedule while disabled (unset, empty or any other value): nothing runs at all', () => {
    for (const value of [undefined, '', 'disabled', 'ENABLED', 'true']) {
        const { ran } = simulate({ event: 'schedule', vars: value === undefined ? {} : { NIGHTLY_SCHEDULE_RUN: value } });
        assert.deepEqual(ran, [], String(value));
    }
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
    const step = YML.slice(YML.indexOf('        id: issue\n'), YML.indexOf('      - uses: actions/upload-artifact@v6', YML.indexOf('        id: issue\n')));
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
