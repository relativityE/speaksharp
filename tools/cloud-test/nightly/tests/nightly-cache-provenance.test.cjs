"use strict";
// the PM's review of set 1, items 2 and 3: where the nightly's Playwright caches come from.
//  - The Chromium key carries OS, arch, runner image, the ONE pinned playwright-core version (which fixes the Chromium
//    build) and the lockfile hash; the legs' restore, the warm save and the warm lookup use the byte-identical key.
//  - The warm job looks the exact key up first (lookup-only) and does no install or save on an exact hit.
// Each check has a negative control.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const ACTION = read('.github/actions/setup-environment/action.yml');
const NODE_YML = read('.github/workflows/nightly-node.yml');
const IDENTITY = path.join(ROOT, 'scripts/ci/playwright-cache-identity.sh');

function identity(env, lockText) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-id-'));
    const lock = path.join(dir, 'pnpm-lock.yaml');
    if (lockText !== null) fs.writeFileSync(lock, lockText);
    const out = path.join(dir, 'out');
    fs.writeFileSync(out, '');
    const r = spawnSync('bash', [IDENTITY, lock], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries(fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=')));
}
const IMAGE = { ImageOS: 'ubuntu24', ImageVersion: '20261220.1' };
const LOCK_ONE = "packages:\n  '@playwright/test@1.57.0':\n    resolution: {}\n  playwright-core@1.57.0:\n    resolution: {}\nsnapshots:\n  playwright-core@1.57.0: {}\n";

test('identity: runner image plus the one playwright-core version the real lockfile pins', () => {
    const real = identity(IMAGE, read('pnpm-lock.yaml'));
    const pinned = [...new Set([...read('pnpm-lock.yaml').matchAll(/^ {2}playwright-core@(\d+\.\d+\.\d+):/gm)].map((m) => m[1]))];
    assert.equal(pinned.length, 1, 'the lockfile pins one playwright-core');
    assert.deepEqual(real, { version: 'ubuntu24-20261220.1', playwright: pinned[0] });
    // @playwright/test and playwright-core move together in the lockfile, so the core pin is the test runner's pin.
    assert.ok(read('pnpm-lock.yaml').includes(`  '@playwright/test@${pinned[0]}':\n`));
});

test('NEGATIVE: identity guesses nothing — no image, an unknown image, no lockfile, zero or two playwright-core pins', () => {
    assert.deepEqual(identity({}, LOCK_ONE), { playwright: '1.57.0' });
    assert.deepEqual(identity({ ImageOS: 'ubuntu24', ImageVersion: 'unknown' }, LOCK_ONE), { playwright: '1.57.0' });
    assert.deepEqual(identity(IMAGE, null), { version: 'ubuntu24-20261220.1' });
    assert.deepEqual(identity(IMAGE, 'packages:\n'), { version: 'ubuntu24-20261220.1' });
    assert.deepEqual(identity(IMAGE, `${LOCK_ONE}  playwright-core@1.58.0:\n    resolution: {}\n`), { version: 'ubuntu24-20261220.1' });
});

const KEY = "pw-chromium-${{ runner.os }}-${{ runner.arch }}-${{ steps.pw-img.outputs.version }}-pwcore${{ steps.pw-img.outputs.playwright }}-${{ hashFiles('pnpm-lock.yaml') }}";
/** Every `key:` of a step that touches ~/.cache/ms-playwright. */
function browserKeys(text) {
    return text.split(/\n\s+- (?:name|uses): /).filter((s) => /path: ~\/\.cache\/ms-playwright/.test(s))
        .map((s) => (/^\s+key: (.+)$/m.exec(s) || [])[1]);
}
function keyProblems(action, workflow) {
    const p = [];
    const keys = [...browserKeys(action), ...browserKeys(workflow)];
    if (keys.length !== 3) p.push(`expected 3 browser cache keys (restore, save, warm lookup), saw ${keys.length}`);
    for (const k of keys) if (k !== KEY) p.push(`key differs: ${k}`);
    for (const part of ['${{ runner.os }}', '${{ runner.arch }}', 'steps.pw-img.outputs.version', 'pwcore${{ steps.pw-img.outputs.playwright }}', "hashFiles('pnpm-lock.yaml')"]) {
        if (!keys.every((k) => k && k.includes(part))) p.push(`a key lacks ${part}`);
    }
    // No key is built when a part of the identity is unknown.
    const restore = action.slice(action.indexOf('    - name: Restore the Chromium download'));
    if (!/^      if: steps\.pw-img\.outputs\.version != '' && steps\.pw-img\.outputs\.playwright != ''$/m.test(restore.slice(0, restore.indexOf('\n    - name: ', 5)))) p.push('restore runs without a full identity');
    if (!/^      run: bash scripts\/ci\/playwright-cache-identity\.sh$/m.test(action)) p.push('action does not take its identity from the script');
    if (/restore-keys:/.test(restore.slice(0, restore.indexOf('\n    - name: ', 5)))) p.push('restore-keys on the browser restore');
    return p;
}

test('provenance: the restore, warm save and warm lookup keys are one string carrying OS, arch, image, playwright-core and the lockfile', () => {
    assert.deepEqual(keyProblems(ACTION, NODE_YML), []);
    // The apt bundle key is still ci.yml deps-prep's exactly (that job is the only writer of it).
    const aptKey = "apt-deps-${{ runner.os }}-${{ runner.arch }}-${{ steps.pw-img.outputs.version }}-noble-${{ hashFiles('pnpm-lock.yaml') }}-${{ hashFiles('scripts/ci/apt-prefetch.sh') }}";
    assert.ok(ACTION.includes(`        key: ${aptKey}\n`));
    assert.ok(read('.github/workflows/ci.yml').includes(`          key: ${aptKey.replace('steps.pw-img.', 'steps.img.')}\n`));
});

test('NEGATIVE: a key without the playwright-core pin, without the lockfile, or one that drifts between restore and save is caught', () => {
    const mutants = {
        'no playwright-core in the restore': ACTION.replace(KEY, KEY.replace('-pwcore${{ steps.pw-img.outputs.playwright }}', '')),
        'no lockfile in the save': (() => { const i = ACTION.lastIndexOf(KEY); return ACTION.slice(0, i) + KEY.replace("-${{ hashFiles('pnpm-lock.yaml') }}", '') + ACTION.slice(i + KEY.length); })(),
        'no arch': ACTION.split(KEY).join(KEY.replace('-${{ runner.arch }}', '')),
        'restore-keys added': ACTION.replace(`        key: ${KEY}\n`, `        key: ${KEY}\n        restore-keys: pw-chromium-\n`),
        'restore without a playwright-core pin': ACTION.replace("      if: steps.pw-img.outputs.version != '' && steps.pw-img.outputs.playwright != ''\n      uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4",
            "      if: steps.pw-img.outputs.version != ''\n      uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4"),
    };
    for (const [name, text] of Object.entries(mutants)) {
        assert.notEqual(text, ACTION, name);
        assert.ok(keyProblems(text, NODE_YML).length > 0, name);
    }
    assert.ok(keyProblems(ACTION, NODE_YML.replace('-pwcore${{ steps.pw-img.outputs.playwright }}', '')).length > 0, 'warm lookup drifts');
});

function warmBody(text) {
    return text.slice(text.indexOf('\n  playwright-cache-warm:\n'), text.indexOf('\n  coaching-j1:\n'));
}
function warmProblems(text) {
    const body = warmBody(text);
    const steps = body.split('\n      - ').slice(1).map((s) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'));
    const p = [];
    const lookup = steps.findIndex((s) => /^\s*id: pw-lookup$/m.test(s));
    const warm = steps.findIndex((s) => s.includes('uses: ./.github/actions/setup-environment'));
    const idStep = steps.findIndex((s) => /^\s*id: pw-img$/m.test(s));
    if (idStep < 0 || lookup < 0 || warm < 0 || !(idStep < lookup && lookup < warm)) return ['identity, lookup, warm are not in that order'];
    if (!/^          lookup-only: true$/m.test(steps[lookup])) p.push('lookup restores files');
    if (!steps[lookup].includes('uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830 # v4')) p.push('lookup is not restore-only');
    const exactHit = "steps.pw-lookup.outputs.cache-hit == 'true' && steps.pw-lookup.outputs.cache-matched-key == steps.pw-lookup.outputs.cache-primary-key";
    if (!steps[warm].includes(`if: steps.pw-lookup.outcome == 'success' && !(${exactHit})`)) p.push('warm work is not skipped on an exact hit');
    if (steps.filter((s) => /setup-environment|pnpm (install|exec)|playwright install|actions\/setup-node/.test(s)).length !== 1) p.push('install work outside the gated step');
    return p;
}

test('warm job: identity, exact lookup (lookup-only), and the install + save only when the exact key is missing', () => {
    assert.deepEqual(warmProblems(NODE_YML), []);
    // It still holds no credential and nothing waits on it (nightly-schedule-fixture.test.cjs checks the job graph).
    assert.doesNotMatch(warmBody(NODE_YML), /secrets\.|^    environment:|contents: write|GH_TOKEN/m);
});

test('NEGATIVE: a warm job that installs on a hit, restores files, or warms before looking up is caught', () => {
    const body = warmBody(NODE_YML);
    const swap = (a, b) => NODE_YML.replace(body, body.replace(a, b));
    const mutants = {
        'no lookup-only': swap('          lookup-only: true\n', ''),
        'always warms': swap(/        if: steps\.pw-lookup\.outcome == 'success' && !\(.*\)\n/.exec(body)[0], ''),
        'warms on cache-hit alone': swap(" && steps.pw-lookup.outputs.cache-matched-key == steps.pw-lookup.outputs.cache-primary-key)", ')'),
        'no lookup': swap('        id: pw-lookup\n', ''),
    };
    for (const [name, text] of Object.entries(mutants)) {
        assert.notEqual(text, NODE_YML, name);
        assert.ok(warmProblems(text).length > 0, name);
    }
});

// ── Item 2, second half: only the credential-free warm job can write a cache; every other nightly setup is restore-only. ──
/** nightly-node.yml and every reusable workflow it calls (transitively). */
function nightlyWorkflows() {
    const seen = new Map();
    const visit = (rel) => {
        if (seen.has(rel)) return;
        const text = read(rel);
        seen.set(rel, text);
        for (const m of text.matchAll(/^\s+uses: \.\/(\.github\/workflows\/[\w.-]+\.ya?ml)\s*$/gm)) visit(m[1]);
    };
    visit('.github/workflows/nightly-node.yml');
    return seen;
}
function jobs(text) {
    const lines = text.split('\n');
    const out = [];
    for (const line of lines.slice(lines.indexOf('jobs:') + 1)) {
        const j = /^  ([a-z0-9][\w-]*):\s*$/.exec(line);
        if (j) { out.push({ name: j[1], body: '' }); continue; }
        if (out.length) out[out.length - 1].body += `${line}\n`;
    }
    return out;
}
const credentialed = (body) => /secrets\.|^    environment:|^    secrets: inherit/m.test(body);
function writeProblems(action, workflows) {
    const p = [];
    // The action: with playwright-cache 'restore' no step that can save a cache is active.
    for (const step of action.split('\n    - name: ').slice(1)) {
        const name = step.slice(0, step.indexOf('\n'));
        const cond = (/^      if: (.+)$/m.exec(step) || [])[1] || '';
        if (/uses: actions\/cache@/.test(step) && !/inputs\.playwright-cache != 'restore'/.test(cond)) p.push(`action: '${name}' saves in restore mode`);
        if (/uses: actions\/cache\/save@/.test(step) && !/^inputs\.playwright-cache == 'warm' && /.test(cond)) p.push(`action: '${name}' saves outside warm`);
    }
    let credentialedSetups = 0;
    for (const [file, text] of workflows) {
        if (/uses: actions\/cache(\/save)?@/.test(text)) p.push(`${file}: a saving cache action`);
        for (const job of jobs(text)) {
            const lookups = job.body.split(/\n\s+- /).filter((s) => /uses: actions\/cache\/restore@/.test(s));
            for (const step of lookups) if (job.name !== 'playwright-cache-warm' || !/lookup-only: true/.test(step)) p.push(`${file} ${job.name}: a cache restore outside the warm lookup`);
            const setups = job.body.split(/\n\s+- /).filter((s) => s.includes('uses: ./.github/actions/setup-environment'));
            for (const s of setups) {
                const mode = (/^\s+playwright-cache: '([a-z]+)'$/m.exec(s) || [])[1];
                if (job.name === 'playwright-cache-warm') {
                    if (mode !== 'warm' || credentialed(job.body) || !/^    permissions:\n      contents: read\n/m.test(job.body) ||
                        !/persist-credentials: false/.test(job.body)) p.push(`${file} ${job.name}: the warm job is not credential-free`);
                } else if (mode !== 'restore') p.push(`${file} ${job.name}: setup-environment is not restore-only (${mode})`);
                else if (credentialed(job.body)) credentialedSetups++;
            }
        }
    }
    if (credentialedSetups < 6) p.push(`only ${credentialedSetups} credentialed setups found`);
    return p;
}

test('restore-only: the warm job is the only cache writer and holds no credential; every other nightly setup writes no cache', () => {
    const wf = nightlyWorkflows();
    assert.deepEqual([...wf.keys()].sort(), ['.github/workflows/billing-local-stack-journey.yml',
        '.github/workflows/nightly-local-retention-stack.yml', '.github/workflows/nightly-node.yml',
        '.github/workflows/nightly-ordinary-journey.yml', '.github/workflows/nightly-stripe-test-qualification.yml']);
    assert.deepEqual(writeProblems(ACTION, wf), []);
});

test('NEGATIVE: a saving pnpm store, a warming leg, a saving cache step, a credentialed warm job or a stray restore is caught', () => {
    const wf = nightlyWorkflows();
    const node = wf.get('.github/workflows/nightly-node.yml');
    const ord = wf.get('.github/workflows/nightly-ordinary-journey.yml');
    const withFile = (file, text) => new Map([...wf, [file, text]]);
    const cases = {
        'pnpm store saves in restore mode': [ACTION.replace("      if: inputs.playwright-cache != 'restore'\n      uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4", '      uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4'), wf],
        'browser save outside warm': [ACTION.replace("      if: inputs.playwright-cache == 'warm' && steps.pw-browser-cache.outcome", "      if: steps.pw-browser-cache.outcome"), wf],
        'a leg warms': [ACTION, withFile('.github/workflows/nightly-ordinary-journey.yml', ord.replace("          playwright-cache: 'restore'", "          playwright-cache: 'warm'"))],
        'a leg with no cache mode': [ACTION, withFile('.github/workflows/nightly-ordinary-journey.yml', ord.replace("          playwright-cache: 'restore'\n", ''))],
        'a saving cache step in a workflow': [ACTION, withFile('.github/workflows/nightly-ordinary-journey.yml', ord.replace('      - uses: ./.github/actions/setup-environment\n',
            '      - uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4\n        with:\n          path: x\n          key: y\n      - uses: ./.github/actions/setup-environment\n'))],
        'the warm job gets a secret': [ACTION, withFile('.github/workflows/nightly-node.yml', node.replace("          playwright-cache: 'warm'\n",
            "          playwright-cache: 'warm'\n        env:\n          K: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}\n"))],
        'the warm lookup restores files': [ACTION, withFile('.github/workflows/nightly-node.yml', node.replace('          lookup-only: true\n', ''))],
    };
    for (const [name, [action, workflows]] of Object.entries(cases)) {
        assert.ok(action !== ACTION || workflows !== wf, name);
        assert.ok(writeProblems(action, workflows).length > 0, name);
    }
});
