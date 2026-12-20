import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import runner from '../../tools/cloud-test/nightly/j8-live-adapters.cjs';

const { drainTagged, scanTaggedPids, spawnRunner } = runner;

// This CI-only fixture uses a blank document in a fresh browser profile. The browser launches
// in a separate group so killing only the timed-out driver's group cannot pass this test.
const driver = `
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const [browser, profile] = process.argv.slice(1);
const child = spawn(browser, ['--headless', '--disable-dev-shm-usage', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-extensions', '--no-first-run',
    '--no-default-browser-check', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, 'about:blank'], { detached: true, stdio: 'ignore' });
child.on('error', () => process.exit(41));
child.on('exit', () => process.exit(42));
const ready = setInterval(() => {
    if (existsSync(join(profile, 'DevToolsActivePort'))) {
        process.stdout.write('browser-ready:' + child.pid + '\\n');
        clearInterval(ready);
    }
}, 25);
`;

const procState = pid => {
    try {
        const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
        return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return 'gone';
        throw error;
    }
};

test('a real installed browser is drained after a timed-out driver and an incomplete process scan',
    { skip: process.env.CT_REQUIRE_BROWSER_TIMEOUT_PROOF !== '1', timeout: 25_000 }, async () => {
    const browser = process.env.CT_CHROME;
    assert.ok(isAbsolute(browser ?? '') && existsSync(browser), 'exact identity-bound browser executable missing');
    const profile = mkdtempSync(join(tmpdir(), 'nightly-browser-timeout-'));
    const boundPath = realpathSync(browser);
    let boundBrowsersAtTimeout = new Set();
    let incompleteScanInjected = false;
    let observedTag;
    try {
        const run = spawnRunner({ stderr: 'ignore', drain: tag => {
            observedTag = tag;
            return drainTagged(tag, { list: value => {
                const scan = scanTaggedPids(value);
                if (incompleteScanInjected) return scan;
                incompleteScanInjected = true;
                boundBrowsersAtTimeout = new Set(scan.pids.filter(pid => {
                    try { return realpathSync('/proc/' + pid + '/exe') === boundPath; }
                    catch { return false; }
                }));
                // Model one temporarily unreadable peer without discarding the real tagged browser.
                return { pids: scan.pids, complete: false };
            } });
        } });
        const allowed = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
        const env = Object.fromEntries(allowed.filter(name => typeof process.env[name] === 'string')
            .map(name => [name, process.env[name]]));
        const r = await run(process.execPath, ['-e', driver, browser, profile], { env, cwd: profile, timeout: 9_000 });
        const matches = [...r.stdout.matchAll(/^browser-ready:([1-9][0-9]*)$/gm)];
        assert.equal(matches.length, 1, 'Chromium never proved readiness');
        const pid = Number(matches[0][1]);
        assert.ok(incompleteScanInjected && boundBrowsersAtTimeout.has(pid), 'the browser was not alive and tagged at the deadline');
        assert.deepEqual({ deadline: r.timedOut, exitCode: r.status, drained: r.drained },
            { deadline: true, exitCode: null, drained: true });
        assert.ok(['gone', 'Z', 'X'].includes(procState(pid)), 'the browser stayed live after drain');
    } finally {
        if (observedTag) await drainTagged(observedTag);
        rmSync(profile, { recursive: true, force: true });
    }
});
