// #2034 diagnostic: observation only. Inert unless VITEST_DIAG_DIR is set (CI sets it on unit shard 3 only).
//
// Vitest 3.2.4's worker gives each worker -> main `onTaskUpdate` RPC a fixed 60 s timer. On CI, shard 3
// intermittently fails with `Timeout calling "onTaskUpdate"` while every test passes. A local run of the same
// shard did not reproduce it (worst worker stall 4.1 s, main 0.3 s), so this records, on the real runner:
//   - this worker's event-loop stalls (with wall-clock time and the running test);
//   - the round-trip time of every onTaskUpdate RPC, and any RPC that is slow or rejected;
//   - per-file start/end wall-clock times, to line up with the main-process and host samples.
// It never changes a result: the RPC wrapper re-throws exactly what the original call threw.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, expect } from 'vitest';
import { setInterval as realSetInterval, clearInterval as realClearInterval } from 'node:timers';

const DIR = process.env.VITEST_DIAG_DIR;

if (DIR) {
  // Tests may install fake timers (Date, hrtime, performance); process.uptime is not faked.
  const nowMs = () => process.uptime() * 1000;
  const wallBase = Date.now() - nowMs();
  const wall = (ms = nowMs()) => new Date(wallBase + ms).toISOString();
  fs.mkdirSync(DIR, { recursive: true });
  const out = path.join(DIR, `worker-${process.pid}.jsonl`);
  const emit = (record) => fs.appendFileSync(out, `${JSON.stringify({ pid: process.pid, ...record })}\n`);

  const file = path.relative(process.cwd(), expect.getState().testPath ?? '(unknown)');
  const fileStart = nowMs();
  let currentTest = '(file setup/import)';
  const loop = { max: 0, maxAt: null, maxTest: null };
  const rpc = { calls: 0, maxRttMs: 0, maxSentAt: null, rejected: 0 };

  const tick = 200;
  let last = nowMs();
  const sample = () => {
    const now = nowMs();
    const gap = now - last - tick;
    last = now;
    if (gap > loop.max) Object.assign(loop, { max: gap, maxAt: wall(now - gap), maxTest: currentTest });
    if (gap > 5000) emit({ kind: 'worker-stall', file, test: currentTest, stallMs: Math.round(gap), startedAt: wall(now - gap) });
  };
  const timer = realSetInterval(sample, tick);

  const state = globalThis.__vitest_worker__;
  const WRAPPED = Symbol.for('speaksharp.diag2034.rpcWrapped');
  if (state?.rpc && !state[WRAPPED]) {
    const original = state.rpc;
    state.rpc = new Proxy(original, {
      get(target, prop, receiver) {
        const fn = Reflect.get(target, prop, receiver);
        if (prop !== 'onTaskUpdate' || typeof fn !== 'function') return fn;
        const wrapped = (...args) => {
          const sent = nowMs();
          const settle = (outcome) => {
            const rtt = nowMs() - sent;
            rpc.calls += 1;
            if (rtt > rpc.maxRttMs) Object.assign(rpc, { maxRttMs: Math.round(rtt), maxSentAt: wall(sent) });
            if (outcome !== 'ok') rpc.rejected += 1;
            if (rtt > 5000 || outcome !== 'ok') emit({ kind: 'rpc', method: 'onTaskUpdate', file, test: currentTest, sentAt: wall(sent), rttMs: Math.round(rtt), outcome });
          };
          return fn(...args).then(
            (value) => { settle('ok'); return value; },
            (error) => { settle('rejected'); throw error; },
          );
        };
        wrapped.asEvent = fn.asEvent;
        return wrapped;
      },
    });
    state[WRAPPED] = true;
  }

  beforeEach((ctx) => { sample(); currentTest = ctx.task.name; });
  afterEach(() => { sample(); });
  afterAll(() => {
    sample();
    realClearInterval(timer);
    emit({
      kind: 'file', file, startedAt: wall(fileStart), endedAt: wall(), durationMs: Math.round(nowMs() - fileStart),
      worstWorkerStallMs: Math.round(loop.max), worstStallAt: loop.maxAt, worstStallTest: loop.maxTest,
      onTaskUpdate: { ...rpc, note: 'calls settled before afterAll; slow or rejected later calls are emitted as kind=rpc' },
    });
  });
}
