// #2034 diagnostic reporter for the Vitest main (parent) process: observation only. Added to the reporter list
// by scripts/test-audit.sh only when VITEST_DIAG_DIR is set (CI sets it on unit shard 3 only).
//
// Records, with wall-clock times that line up with the worker and host samples:
//   - main event-loop stalls;
//   - when each worker onTaskUpdate arrives in main and how long main takes before its reply is ready
//     (the reply waits on every reporter's onTaskUpdate);
//   - the coverage hand-off per test file (the provider's onAfterSuiteRun runs synchronously in main);
//   - each test module's end time.
// Every wrapper calls the original and returns or re-throws its exact result.
import fs from 'node:fs';
import path from 'node:path';
import { setInterval as realSetInterval, clearInterval as realClearInterval } from 'node:timers';

const DIR = process.env.VITEST_DIAG_DIR;
const nowMs = () => process.uptime() * 1000;
const wallBase = Date.now() - nowMs();
const wall = (ms = nowMs()) => new Date(wallBase + ms).toISOString();

export default class MainDiagnostics {
  onInit(ctx) {
    if (!DIR) return;
    this.ctx = ctx;
    fs.mkdirSync(DIR, { recursive: true });
    this.out = path.join(DIR, 'main.jsonl');
    this.summary = { mainMaxStallMs: 0, mainMaxStallAt: null, onTaskUpdate: { calls: 0, maxHandleMs: 0, maxReceivedAt: null }, coverage: { calls: 0, maxMs: 0, maxAt: null } };
    this.emit({ kind: 'start', at: wall(), pid: process.pid });
    const tick = 200;
    let last = nowMs();
    this.timer = realSetInterval(() => {
      const now = nowMs();
      const gap = now - last - tick;
      last = now;
      if (gap > this.summary.mainMaxStallMs) Object.assign(this.summary, { mainMaxStallMs: Math.round(gap), mainMaxStallAt: wall(now - gap) });
      if (gap > 2000) this.emit({ kind: 'main-stall', stallMs: Math.round(gap), startedAt: wall(now - gap) });
    }, tick);
    this.wrapRunHandlers();
  }

  emit(record) { fs.appendFileSync(this.out, `${JSON.stringify(record)}\n`); }

  wrapRunHandlers() {
    const run = this.ctx?._testRun;
    if (run && typeof run.updated === 'function' && !run.__diag2034) {
      const original = run.updated.bind(run);
      const s = this.summary.onTaskUpdate;
      run.updated = async (update, events) => {
        const received = nowMs();
        try { return await original(update, events); } finally {
          const ms = nowMs() - received;
          s.calls += 1;
          if (ms > s.maxHandleMs) Object.assign(s, { maxHandleMs: Math.round(ms), maxReceivedAt: wall(received) });
          if (ms > 2000) this.emit({ kind: 'main-onTaskUpdate', receivedAt: wall(received), handleMs: Math.round(ms), packs: update?.length ?? 0, events: events?.length ?? 0 });
        }
      };
      run.__diag2034 = true;
    }
    const provider = this.ctx?.coverageProvider;
    if (provider && typeof provider.onAfterSuiteRun === 'function' && !provider.__diag2034) {
      const original = provider.onAfterSuiteRun.bind(provider);
      const s = this.summary.coverage;
      provider.onAfterSuiteRun = (meta) => {
        const started = nowMs();
        try { return original(meta); } finally {
          const ms = nowMs() - started;
          s.calls += 1;
          if (ms > s.maxMs) Object.assign(s, { maxMs: Math.round(ms), maxAt: wall(started) });
          if (ms > 1000) this.emit({ kind: 'coverage-onAfterSuiteRun', at: wall(started), ms: Math.round(ms), files: (meta?.testFiles ?? []).map((f) => path.relative(process.cwd(), f)) });
        }
      };
      provider.__diag2034 = true;
    }
  }

  // The coverage provider and test run may be created after onInit; wrap them as soon as they exist.
  onTestRunStart() { if (DIR) this.wrapRunHandlers(); }

  onTestModuleEnd(testModule) {
    if (!DIR) return;
    this.wrapRunHandlers();
    this.emit({ kind: 'module-end', at: wall(), file: path.relative(process.cwd(), testModule.moduleId ?? ''), durationMs: Math.round(testModule.diagnostic?.()?.duration ?? 0) });
  }

  onFinished(files, errors) {
    if (!DIR) return;
    realClearInterval(this.timer);
    this.emit({ kind: 'finished', at: wall(), files: files?.length ?? 0, unhandledErrors: (errors ?? []).map((e) => String(e?.message ?? e).slice(0, 200)), ...this.summary });
  }
}
