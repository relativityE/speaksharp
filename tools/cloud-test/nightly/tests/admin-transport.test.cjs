"use strict";
// The bounded admin transport used by J8 and the ordinary-journey teardown: per-request deadline, capped sends per phase, caller cancel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { boundedAdminTransport } = require('../admin-transport.cjs');

const stalled = (seen = []) => (_url, init) => new Promise((_resolve, reject) => {
    seen.push(init.signal);
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
});

test('a request that never answers is aborted at its own deadline', { timeout: 5000 }, async () => {
    const transport = boundedAdminTransport({ fetchImpl: stalled(), deadlineMs: 20, allowances: { bind: 1, teardown: 0 } });
    transport.setPhase('bind');
    await assert.rejects(transport.fetch('https://example.test/a'), { code: 'ADMIN_DEADLINE' });
});

test('each phase has its own allowance, and a request past it is refused unsent', async () => {
    let calls = 0;
    const transport = boundedAdminTransport({ fetchImpl: async () => { calls += 1; return {}; }, deadlineMs: 1000, allowances: { bind: 2, teardown: 1 } });
    transport.setPhase('bind');
    await transport.fetch('a'); await transport.fetch('b');
    await assert.rejects(transport.fetch('c'), { code: 'ADMIN_ALLOWANCE' });
    assert.equal(calls, 2);
    assert.deepEqual([transport.remaining('bind'), transport.remaining('teardown')], [0, 1]);
    transport.setPhase('teardown');
    await transport.fetch('d');
    assert.deepEqual(transport.sent(), { bind: 2, teardown: 1 });
});

test('caller cancellation still reaches the request', { timeout: 5000 }, async () => {
    const seen = [], caller = new AbortController();
    const transport = boundedAdminTransport({ fetchImpl: stalled(seen), deadlineMs: 2000, allowances: { bind: 1, teardown: 0 } });
    transport.setPhase('bind');
    const pending = transport.fetch('a', { signal: caller.signal });
    caller.abort(new Error('caller stopped'));
    await assert.rejects(pending, /caller stopped/);
    assert.equal(seen[0].aborted, true);
});

test('nothing is sent without a phase, and unknown phases or bad limits are refused', async () => {
    let calls = 0;
    const make = (over) => boundedAdminTransport({ fetchImpl: async () => { calls += 1; }, deadlineMs: 1000, allowances: { bind: 1, teardown: 1 }, ...over });
    await assert.rejects(make().fetch('a'), { code: 'ADMIN_PHASE' });
    assert.throws(() => make().setPhase('other'), { code: 'ADMIN_PHASE' });
    assert.throws(() => make({ deadlineMs: 0 }), /deadline/);
    assert.throws(() => make({ allowances: { bind: 1 } }), /allowance/);
    assert.equal(calls, 0);
});
