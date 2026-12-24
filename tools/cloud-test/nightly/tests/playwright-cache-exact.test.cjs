"use strict";
// the PM's review of set 1, item 1: a restored Chromium download is used only on an EXACT key match. actions/cache/restore also
// matches by prefix (no restore-keys needed), so a non-exact restore must become a clean miss: only that disposable browser
// directory is removed and the pinned Chromium is installed from the network. This runs the real script on a temp HOME and
// checks the setup-environment wiring, each with negative controls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '../../../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/playwright-cache-exact.sh');
const ACTION = fs.readFileSync(path.join(ROOT, '.github/actions/setup-environment/action.yml'), 'utf8');
const KEY = 'pw-chromium-Linux-X64-ubuntu24-20261220.1-pwcore1.57.0-0123abcd';

function home() {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-exact-'));
    fs.mkdirSync(path.join(h, '.cache/ms-playwright/chromium-1200'), { recursive: true });
    fs.writeFileSync(path.join(h, '.cache/ms-playwright/chromium-1200/chrome'), 'restored binary');
    fs.mkdirSync(path.join(h, '.cache/other'), { recursive: true });
    fs.writeFileSync(path.join(h, '.cache/other/keep'), 'not the cache');
    return h;
}
function run(h, env, dir = path.join(h, '.cache/ms-playwright')) {
    const outFile = path.join(h, 'github-output');
    fs.writeFileSync(outFile, '');
    const r = spawnSync('bash', [SCRIPT, dir], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: outFile, ...env }, encoding: 'utf8' });
    return { status: r.status, out: fs.readFileSync(outFile, 'utf8'), log: r.stdout + r.stderr,
        browser: fs.existsSync(path.join(h, '.cache/ms-playwright/chromium-1200/chrome')),
        sibling: fs.existsSync(path.join(h, '.cache/other/keep')) };
}

test('exact hit: the restored Chromium is kept and reported exact', () => {
    const r = run(home(), { CACHE_HIT: 'true', PRIMARY_KEY: KEY, MATCHED_KEY: KEY });
    assert.equal(r.status, 0, r.log);
    assert.equal(r.out, 'exact=true\n');
    assert.ok(r.browser && r.sibling);
});

test('miss path: a prefix restore (cache-hit false) is discarded as a clean miss; only the browser cache goes', () => {
    for (const env of [
        { CACHE_HIT: 'false', PRIMARY_KEY: KEY, MATCHED_KEY: `${KEY}-foreign` },   // a longer key that starts with ours
        { CACHE_HIT: '', PRIMARY_KEY: KEY, MATCHED_KEY: `${KEY}0` },                 // cache-hit unset
        { CACHE_HIT: 'true', PRIMARY_KEY: KEY, MATCHED_KEY: `${KEY}-foreign` },     // a cache-hit that disagrees with the keys
        { CACHE_HIT: 'true', PRIMARY_KEY: '', MATCHED_KEY: KEY },                    // no primary key to be exact against
    ]) {
        const r = run(home(), env);
        assert.equal(r.status, 0, r.log);
        assert.equal(r.out, 'exact=false\n', JSON.stringify(env));
        assert.equal(r.browser, false, `restored binaries survived: ${JSON.stringify(env)}`);
        assert.equal(r.sibling, true, 'only the disposable browser cache is removed');
        assert.match(r.log, /not the exact key/);
    }
});

test('nothing restored: nothing is removed and the network install runs (exact=false)', () => {
    const r = run(home(), { CACHE_HIT: '', PRIMARY_KEY: KEY, MATCHED_KEY: '' });
    assert.equal(r.status, 0, r.log);
    assert.equal(r.out, 'exact=false\n');
    assert.ok(r.browser && r.sibling);
});

test('NEGATIVE: the script refuses any directory that is not the Playwright browser cache, and removes nothing', () => {
    const h = home();
    for (const dir of ['/', h, path.join(h, '.cache'), path.join(h, '.cache/other'), '']) {
        const r = run(h, { CACHE_HIT: 'false', PRIMARY_KEY: KEY, MATCHED_KEY: `${KEY}x` }, dir);
        assert.notEqual(r.status, 0, dir);
        assert.ok(r.browser && r.sibling, dir);
    }
});

/** Steps of the composite action, by name. */
function steps(text) {
    return text.split('\n    - name: ').slice(1).map((chunk) => ({ name: chunk.slice(0, chunk.indexOf('\n')).trim().replace(/^'(.*)'$/, '$1'), body: chunk }));
}
/** Every reason the action could use non-exact binaries; [] when the wiring is right. */
function wiringProblems(text) {
    const all = steps(text);
    const at = (re) => all.findIndex((s) => re.test(s.name));
    const restore = at(/^Restore the Chromium download/);
    const exact = at(/^Keep the restored Chromium only on an exact key match$/);
    const install = at(/^Install Playwright browser \(chromium\)$/);
    const save = at(/^Save the Chromium download/);
    const p = [];
    if (restore < 0 || exact < 0 || install < 0 || save < 0) return ['a step is missing'];
    if (!(restore < exact && exact < install && install < save)) p.push('order is not restore, exact check, install, save');
    const e = all[exact].body;
    if (!/^      id: pw-browser-exact$/m.test(e)) p.push('exact step id');
    if (!/^      if: steps\.pw-browser-cache\.outcome == 'success'$/m.test(e)) p.push('exact step does not run after every restore');
    for (const line of ['        CACHE_HIT: ${{ steps.pw-browser-cache.outputs.cache-hit }}',
        '        PRIMARY_KEY: ${{ steps.pw-browser-cache.outputs.cache-primary-key }}',
        '        MATCHED_KEY: ${{ steps.pw-browser-cache.outputs.cache-matched-key }}']) if (!e.includes(`${line}\n`)) p.push(`exact env ${line.trim()}`);
    if (!e.includes('run: bash scripts/ci/playwright-cache-exact.sh "$HOME/.cache/ms-playwright"')) p.push('exact step runs the script on the cache path');
    // The install always runs, so a discarded restore is replaced by the pinned Chromium.
    if (!/^      if: inputs\.install-playwright == 'true'$/m.test(all[install].body)) p.push('install is conditional on the cache');
    if (!all[install].body.includes('pnpm exec playwright install chromium')) p.push('install command');
    if (!/steps\.pw-browser-exact\.outputs\.exact != 'true'/.test(all[save].body)) p.push('save is not gated on the exact check');
    // Nothing but the exact check decides from the raw cache-hit of the browser restore.
    for (const s of all) if (s !== all[exact] && /pw-browser-cache\.outputs\.cache-hit/.test(s.body)) p.push(`${s.name} reads the raw cache-hit`);
    return p;
}

test('setup-environment: restore, exact check, pinned install, then save (warm only); nothing else trusts the raw cache-hit', () => {
    assert.deepEqual(wiringProblems(ACTION), []);
    // The apt bundle from the same kind of restore is installed only on its exact cache-hit, and always leaves the workspace.
    const apt = steps(ACTION);
    const aptInstall = apt.find((s) => s.name.startsWith('Install Playwright system deps from the restored bundle'));
    assert.match(aptInstall.body, /^      if: steps\.pw-apt-cache\.outputs\.cache-hit == 'true'$/m);
    assert.match(apt.find((s) => s.name === 'Remove the restored apt bundle from the workspace').body,
        /^      if: always\(\) && steps\.pw-apt-cache\.outcome != 'skipped'$/m);
});

test('NEGATIVE: wiring mutants that would use or save non-exact binaries are each caught', () => {
    const exactStep = ACTION.slice(ACTION.indexOf('    - name: Keep the restored Chromium only on an exact key match'),
        ACTION.indexOf('    - name: Remove Problematic Package Repositories'));
    assert.ok(exactStep.length > 0);
    const mutants = {
        'exact step removed': ACTION.replace(exactStep, ''),
        'exact step only on a reported hit': ACTION.replace("      if: steps.pw-browser-cache.outcome == 'success'\n      shell: bash\n      env:\n        CACHE_HIT",
            "      if: steps.pw-browser-cache.outputs.cache-hit != 'true'\n      shell: bash\n      env:\n        CACHE_HIT"),
        'matched key not passed': ACTION.replace('        MATCHED_KEY: ${{ steps.pw-browser-cache.outputs.cache-matched-key }}\n', ''),
        'install skipped on a reported hit': ACTION.replace("    - name: Install Playwright browser (chromium)\n      if: inputs.install-playwright == 'true'",
            "    - name: Install Playwright browser (chromium)\n      if: inputs.install-playwright == 'true' && steps.pw-browser-cache.outputs.cache-hit != 'true'"),
        'save on the raw cache-hit': ACTION.replace("steps.pw-browser-exact.outputs.exact != 'true'", "steps.pw-browser-cache.outputs.cache-hit != 'true'"),
    };
    for (const [name, text] of Object.entries(mutants)) {
        assert.notEqual(text, ACTION, `${name}: the mutant must change the action`);
        assert.ok(wiringProblems(text).length > 0, name);
    }
});
