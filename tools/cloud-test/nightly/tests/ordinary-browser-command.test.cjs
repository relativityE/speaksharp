"use strict";
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {ordinaryBrowserCommand} = require('../ordinary-browser-command.cjs');
const {DISPATCHES,grepFor} = require('../regression-sequence.cjs');

test('only the eleven known zero-coaching legs get an exact, non-retried command', () => {
    const ids = ['J1.c','J1.d','J4.a','J4.b','J5.a','J5.b','J5.c','J6','J7.a','J7.b','J7.c'];
    assert.deepEqual(DISPATCHES.filter(d=>ordinaryBrowserCommand(d.id)).map(d=>d.id),ids);
    assert.equal(ordinaryBrowserCommand('J9.b'),null);
    assert.equal(ordinaryBrowserCommand('tests/live/anything.live.spec.ts'),null);
    for (const id of ids) {
        const dispatch = DISPATCHES.find(d=>d.id===id);
        const command = ordinaryBrowserCommand(id);
        assert.deepEqual(command.slice(0,7),['pnpm','exec','playwright','test',dispatch.spec,'--grep',grepFor(dispatch)]);
        assert.ok(command.includes('--workers=1') && command.includes('--retries=0'));
    }
});
test('nightly config fixes the public origin and disables content-bearing browser artifacts', () => {
    const s = fs.readFileSync(path.resolve(__dirname,'../../../..','playwright.nightly-deployed.config.ts'),'utf8');
    assert.match(s,/baseURL: 'https:\/\/speaksharp-public\.vercel\.app'/);
    for (const field of ['trace','screenshot','video']) assert.match(s,new RegExp(`${field}: 'off'`));
    assert.doesNotMatch(s,/loadEnv\(|dotenv\.config\(|ignoreHTTPSErrors:\s*true/);
});
