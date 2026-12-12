'use strict';
// Workflow contract: a reusable workflow receives NO caller secret unless the caller passes it. The nightly's
// one-job-per-leg split (#2152) called its child workflows with no `secrets:` block, so every `secrets.*` inside
// them resolved empty and J1 refused with run-owned-browser-capability-missing (nightly 48987017607).
//
// This test derives, from the child workflow itself, exactly which secrets each nightly call can read on its
// nightly path, and requires the caller to pass exactly those: none missing, none extra, never `inherit`.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const yaml = require('js-yaml');

const WORKFLOWS = path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows');
const load = f => yaml.load(fs.readFileSync(path.join(WORKFLOWS, f), 'utf8'));

/** Which child job serves a call, from the child's own routing inputs. */
function childJobFor(file, withValues) {
    if (file === 'nightly-ordinary-journey.yml') return withValues.coaching_dispatch ? 'coaching' : 'ordinary';
    if (file === 'billing-local-stack-journey.yml') return withValues.lane === 'account_deletion' ? 'deletion' : 'journey';
    return null;
}

/**
 * Every secret the job can read for this call. A reference inside an `||` branch whose `inputs.X == 'v'` guards
 * are false for this call (another dispatch's grant, a manual-only key) can never be read, so it is excluded.
 * Runtime guards on step outputs cannot be decided statically, so those references stay required.
 */
function readableSecrets(job, withValues) {
    const text = JSON.stringify(job);
    const needed = new Set();
    for (const expr of text.matchAll(/\$\{\{(.*?)\}\}/g)) {
        for (const branch of expr[1].split('||')) {
            const refs = [...branch.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]);
            if (!refs.length) continue;
            const guards = [...branch.matchAll(/inputs\.([a-z_]+) == '([^']*)'/g)];
            if (guards.every(([, name, value]) => (withValues[name] ?? '') === value)) refs.forEach(r => needed.add(r));
        }
    }
    return needed;
}

/** One entry per enabled nightly job that calls a child workflow. */
function nightlyCalls(node) {
    return Object.entries(node.jobs)
        .filter(([, j]) => typeof j.uses === 'string' && j.if !== '${{ false }}')
        .map(([name, j]) => ({ name, file: path.basename(j.uses), with: j.with ?? {}, secrets: j.secrets }));
}

function contractFailures(node, loadChild = load) {
    const failures = [];
    for (const call of nightlyCalls(node)) {
        const child = loadChild(call.file);
        const jobName = childJobFor(call.file, call.with);
        if (!jobName || !child.jobs?.[jobName]) { failures.push(`${call.name}: unknown child job for ${call.file}`); continue; }
        const expected = readableSecrets(child.jobs[jobName], call.with);
        if (call.secrets === 'inherit') { failures.push(`${call.name}: secrets: inherit exposes every secret`); continue; }
        const passed = call.secrets ?? {};
        for (const s of expected) if (!(s in passed)) failures.push(`${call.name}: missing ${s}`);
        for (const [s, v] of Object.entries(passed)) {
            if (!expected.has(s)) failures.push(`${call.name}: passes ${s}, which its leg never reads`);
            else if (v !== `\${{ secrets.${s} }}`) failures.push(`${call.name}: ${s} must map from secrets.${s}`);
        }
        const declared = child.on?.workflow_call?.secrets ?? {};
        for (const s of expected) {
            if (!(s in declared)) failures.push(`${call.file}: workflow_call must declare ${s}`);
            else if (declared[s]?.required !== false) failures.push(`${call.file}: ${s} must be required: false`);
        }
    }
    return failures;
}

test('every nightly child call passes exactly the secrets its leg reads (no missing, no extra, no inherit)', () => {
    assert.deepEqual(contractFailures(load('nightly-node.yml')), []);
});

test('the derived per-leg sets are the reviewed minimum', () => {
    const node = load('nightly-node.yml');
    const sets = Object.fromEntries(nightlyCalls(node).map(c =>
        [c.name, [...readableSecrets(load(c.file).jobs[childJobFor(c.file, c.with)], c.with)].sort()]));
    const supabase = ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
    const coaching = [...supabase, 'POSTHOG_PERSONAL_API_KEY', 'POSTHOG_PROJECT_ID'];
    const stripe = ['STRIPE_TEST_PRO_PRICE_ID', 'STRIPE_TEST_SECRET_KEY'];
    assert.deepEqual(sets['coaching-j1'], [...coaching, 'NIGHTLY_J1_CLAUDE_GRANT'].sort());
    assert.deepEqual(sets['coaching-j3-a'], [...coaching].sort());
    assert.deepEqual(sets['coaching-j3-b'], [...coaching, 'NIGHTLY_J3B_CLAUDE_GRANT'].sort());
    for (const leg of ['ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c', 'ordinary-j6',
        'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c']) assert.deepEqual(sets[leg], supabase, leg);
    for (const leg of ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a']) assert.deepEqual(sets[leg], stripe, leg);
    for (const set of Object.values(sets)) {
        assert.ok(!set.includes('GEMINI_API_KEY'), 'manual paid_value_loop key never reaches a nightly leg');
        assert.ok(!set.some(s => s.startsWith('STRIPE_LIVE')), 'no live Stripe key');
    }
});

test('negative controls: missing, extra, wrongly mapped and inherited secrets are all rejected', () => {
    const node = load('nightly-node.yml');
    const mutate = (leg, change) => { const n = structuredClone(node); change(n.jobs[leg]); return contractFailures(n); };
    assert.ok(mutate('coaching-j1', j => { delete j.secrets.SUPABASE_SERVICE_ROLE_KEY; })
        .includes('coaching-j1: missing SUPABASE_SERVICE_ROLE_KEY'));
    assert.ok(mutate('coaching-j1', j => { delete j.secrets; }).some(f => f.startsWith('coaching-j1: missing')));
    assert.ok(mutate('coaching-j3-a', j => { j.secrets.NIGHTLY_J1_CLAUDE_GRANT = '${{ secrets.NIGHTLY_J1_CLAUDE_GRANT }}'; })
        .includes('coaching-j3-a: passes NIGHTLY_J1_CLAUDE_GRANT, which its leg never reads'));
    assert.ok(mutate('sandbox-j2', j => { j.secrets.GEMINI_API_KEY = '${{ secrets.GEMINI_API_KEY }}'; })
        .includes('sandbox-j2: passes GEMINI_API_KEY, which its leg never reads'));
    assert.ok(mutate('sandbox-j2', j => { j.secrets.STRIPE_TEST_SECRET_KEY = '${{ secrets.STRIPE_LIVE_SECRET_KEY }}'; })
        .includes('sandbox-j2: STRIPE_TEST_SECRET_KEY must map from secrets.STRIPE_TEST_SECRET_KEY'));
    assert.ok(mutate('ordinary-j6', j => { j.secrets = 'inherit'; })
        .includes('ordinary-j6: secrets: inherit exposes every secret'));
    const undeclared = contractFailures(node, f => {
        const c = load(f);
        if (f === 'billing-local-stack-journey.yml') delete c.on.workflow_call.secrets;
        return c;
    });
    assert.ok(undeclared.includes('billing-local-stack-journey.yml: workflow_call must declare STRIPE_TEST_SECRET_KEY'));
});
