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
    if (file === 'nightly-local-retention-stack.yml') return 'retention';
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
    assert.deepEqual(sets['coaching-j1'], [...coaching, 'NIGHTLY_J1_CLAUDE_FALLBACK_GRANT', 'NIGHTLY_J1_CLAUDE_GRANT'].sort());
    // PO 12-22: each coaching leg's Claude fallback grant, read only on its Gemini-first route (nightly-ordinary-journey.yml).
    assert.deepEqual(sets['coaching-j3-a'], [...coaching, 'NIGHTLY_J3A_CLAUDE_FALLBACK_GRANT'].sort());
    assert.deepEqual(sets['coaching-j3-b'], [...coaching, 'NIGHTLY_J3B_CLAUDE_FALLBACK_GRANT', 'NIGHTLY_J3B_CLAUDE_GRANT'].sort());
    for (const leg of ['ordinary-j1-c', 'ordinary-j1-d', 'ordinary-j4-a', 'ordinary-j4-b', 'ordinary-j5-a', 'ordinary-j5-b', 'ordinary-j5-c', 'ordinary-j6',
        'ordinary-j7-a', 'ordinary-j7-b', 'ordinary-j7-c']) {
        // #9: the ordinary scorer PASSes only on the independent PostHog readback, which runs in the protected parent
        // (ordinary-readback.cjs); the browser child's own env never carries these (run-owned-browser.test.cjs).
        assert.deepEqual(sets[leg], coaching.slice().sort(), leg);
    }
    for (const leg of ['sandbox-deletion', 'sandbox-j2', 'sandbox-j9-a']) assert.deepEqual(sets[leg], stripe, leg);
    // G12: J5.c's isolated checks run on their own disposable local stack, with no Stripe key and no production secret.
    assert.deepEqual(sets['local-j5c-retention'], []);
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

// ---- Runtime presence check: mapping is proved above; this proves the values arrived before any work. ----
const { spawnSync } = require('node:child_process');
const { ROUTES, checkCredentials } = require('../require-credentials-cli.cjs');
const CLI = path.join(__dirname, '..', 'require-credentials-cli.cjs');
const CHECK = /^node tools\/cloud-test\/nightly\/require-credentials-cli\.cjs (\S+|coaching-\$\{\{ steps\.coaching-scope\.outputs\.provider \}\})$/;

test('credential check: names only, fixed codes, every route, unknown route refused', () => {
    const full = route => Object.fromEntries(ROUTES[route].map(n => [n, `value-of-${n}`]));
    for (const route of Object.keys(ROUTES)) {
        assert.deepEqual(checkCredentials(route, full(route)), { ok: true, codes: [`credentials-present:${route}`] });
        for (const name of ROUTES[route]) {
            for (const bad of [undefined, '', '   ']) {
                const env = { ...full(route), [name]: bad };
                assert.deepEqual(checkCredentials(route, env), { ok: false, codes: [`credential-missing:${name}`] });
            }
        }
    }
    assert.deepEqual(checkCredentials('coaching-', {}), { ok: false, codes: ['credential-route-unknown'] });
    assert.deepEqual(checkCredentials('toString', {}), { ok: false, codes: ['credential-route-unknown'] });
    // This morning's J1 shape: URL and domain present, service-role key empty.
    const j1 = { ...full('coaching-gemini'), SUPABASE_SERVICE_ROLE_KEY: '' };
    assert.deepEqual(checkCredentials('coaching-gemini', j1).codes, ['credential-missing:SUPABASE_SERVICE_ROLE_KEY']);
    // A Claude-routed leg without its grant stops before any work.
    assert.deepEqual(checkCredentials('coaching-claude', full('coaching-gemini')).codes,
        ['credential-missing:NIGHTLY_COACHING_PROVIDER_GRANT']);
});

test('credential check CLI exits non-zero and never prints a value', () => {
    const secret = 'sk_test_SHOULD_NEVER_APPEAR_0123456789';
    const run = (route, env) => spawnSync(process.execPath, [CLI, route], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
    const bad = run('sandbox', { STRIPE_TEST_SECRET_KEY: secret, STRIPE_TEST_PRO_PRICE_ID: '' });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, 'credential-missing:STRIPE_TEST_PRO_PRICE_ID\n');
    assert.ok(!(bad.stdout + bad.stderr).includes(secret));
    const good = run('sandbox', { STRIPE_TEST_SECRET_KEY: secret, STRIPE_TEST_PRO_PRICE_ID: 'price_x' });
    assert.equal(good.status, 0);
    assert.equal(good.stdout, 'credentials-present:sandbox\n');
    assert.ok(!(good.stdout + good.stderr).includes(secret));
});

/** Each nightly child job checks its route's credentials before any other step that reads a secret. */
function presenceFailures(loadChild = load) {
    const failures = [];
    const expected = {
        'nightly-ordinary-journey.yml': { ordinary: ['ordinary'], coaching: ['coaching-${{ steps.coaching-scope.outputs.provider }}'] },
        'billing-local-stack-journey.yml': { journey: ['sandbox'], deletion: ['sandbox'] },
    };
    for (const [file, jobs] of Object.entries(expected)) {
        const child = loadChild(file);
        for (const [jobName, [route]] of Object.entries(jobs)) {
            const steps = child.jobs[jobName].steps;
            const at = steps.findIndex(s => CHECK.test(s.run ?? ''));
            if (at < 0) { failures.push(`${file}#${jobName}: no credential check`); continue; }
            const check = steps[at];
            if (check.run.match(CHECK)[1] !== route) failures.push(`${file}#${jobName}: wrong route`);
            const firstSecret = steps.findIndex((s, i) => i !== at && /secrets\./.test(JSON.stringify(s)));
            if (firstSecret >= 0 && firstSecret < at) failures.push(`${file}#${jobName}: a secret is read before the check`);
            if (check['continue-on-error']) failures.push(`${file}#${jobName}: check must not continue on error`);
            const routes = route.startsWith('coaching-') ? ['coaching-gemini', 'coaching-claude'] : [route];
            const need = [...new Set(routes.flatMap(r => ROUTES[r]))].sort();
            if (JSON.stringify(Object.keys(check.env ?? {}).sort()) !== JSON.stringify(need))
                failures.push(`${file}#${jobName}: check env must be exactly ${need.join(',')}`);
            const work = steps.findIndex((s, i) => i > at && /secrets\./.test(JSON.stringify(s)));
            for (const name of Object.keys(check.env ?? {})) {
                const used = steps[work]?.env?.[name];
                if (used !== undefined && used !== check.env[name]) failures.push(`${file}#${jobName}: ${name} differs from the step it guards`);
            }
        }
    }
    return failures;
}

test('every nightly child job runs the credential check before any secret-reading step', () => {
    assert.deepEqual(presenceFailures(), []);
});

test('negative controls: missing, late, wrongly routed or non-blocking checks are rejected', () => {
    const mutate = (file, job, change) => presenceFailures(f => { const c = load(f); if (f === file) change(c.jobs[job].steps); return c; });
    const idx = steps => steps.findIndex(s => CHECK.test(s.run ?? ''));
    assert.ok(mutate('nightly-ordinary-journey.yml', 'ordinary', s => s.splice(idx(s), 1))
        .includes('nightly-ordinary-journey.yml#ordinary: no credential check'));
    assert.ok(mutate('billing-local-stack-journey.yml', 'journey', s => { const [c] = s.splice(idx(s), 1); s.push(c); })
        .includes('billing-local-stack-journey.yml#journey: a secret is read before the check'));
    assert.ok(mutate('billing-local-stack-journey.yml', 'deletion', s => { s[idx(s)].run = s[idx(s)].run.replace('sandbox', 'ordinary'); })
        .includes('billing-local-stack-journey.yml#deletion: wrong route'));
    assert.ok(mutate('nightly-ordinary-journey.yml', 'coaching', s => { s[idx(s)]['continue-on-error'] = true; })
        .includes('nightly-ordinary-journey.yml#coaching: check must not continue on error'));
    assert.ok(mutate('nightly-ordinary-journey.yml', 'coaching', s => { delete s[idx(s)].env.NIGHTLY_COACHING_PROVIDER_GRANT; })
        .some(f => f.startsWith('nightly-ordinary-journey.yml#coaching: check env must be exactly')));
    assert.ok(mutate('nightly-ordinary-journey.yml', 'ordinary', s => { s[idx(s)].env.SUPABASE_ANON_KEY = '${{ secrets.OTHER }}'; })
        .includes('nightly-ordinary-journey.yml#ordinary: SUPABASE_ANON_KEY differs from the step it guards'));
});
