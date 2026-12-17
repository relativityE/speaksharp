// scripts/lint-in-bounded-batches.mjs: CI may run its bounded ESLint batches a few at a time (LINT_CONCURRENCY).
// These tests hold that every batch still runs, output stays whole and in batch order, the limit is respected,
// and any failed or killed batch fails the lint. Unset concurrency keeps the one-at-a-time path.
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, it, expect } from 'vitest';
import { lintConcurrency, lintBatches, runBatchesConcurrently } from '../../scripts/lint-in-bounded-batches.mjs';

const tick = () => new Promise((r) => setTimeout(r, 1));
const batches = (n) => Array.from({ length: n }, (_, i) => ({ label: `b${i}`, files: [`f${i}.ts`] }));

describe('LINT_CONCURRENCY', () => {
  it('unset or empty means one batch at a time; 1 to 4 are accepted', () => {
    expect(lintConcurrency(undefined)).toBe(1);
    expect(lintConcurrency('')).toBe(1);
    for (const n of [1, 2, 3, 4]) expect(lintConcurrency(String(n))).toBe(n);
  });

  it.each(['0', '5', '2.5', '-1', 'all', ' 3x'])('%j is refused, never treated as a default', (value) => {
    expect(() => lintConcurrency(value)).toThrow(/LINT_CONCURRENCY/);
  });

  it('the quality job sets it to 3 and runs the same quality gate', () => {
    const ci = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const gate = ci.jobs.quality.steps.find((s) => s.name === 'Code Quality Gate');
    expect(gate.run.trim()).toBe('pnpm quality');
    expect(gate.env).toEqual({ LINT_CONCURRENCY: '3' });
  });
});

describe('the batch list is unchanged by concurrency', () => {
  it('covers frontend/src in bounded batches, then tests and edge functions, with no file twice', () => {
    const list = lintBatches();
    expect(list.at(-1)).toEqual({ label: 'tests and edge functions', files: ['tests/**/*.{js,jsx,ts,tsx}', 'backend/supabase/functions/**/*.ts'] });
    const files = list.slice(0, -1).flatMap((b) => b.files);
    expect(new Set(files).size).toBe(files.length);
    expect(files.every((f) => f.startsWith('frontend/src/'))).toBe(true);
    expect(Math.max(...list.map((b) => b.files.length))).toBeLessThanOrEqual(250);
  });
});

describe('running batches concurrently', () => {
  it('runs every batch, never more than the limit at once, and prints output in batch order', async () => {
    let running = 0, peak = 0;
    const ran = [];
    const run = async (files) => {
      running += 1; peak = Math.max(peak, running); ran.push(files[0]);
      for (let i = 0; i < (files[0] === 'f0.ts' ? 5 : 1); i += 1) await tick(); // the first batch finishes last
      running -= 1;
      return { status: 0, signal: null, output: `out ${files[0]}\n` };
    };
    let text = '';
    const code = await runBatchesConcurrently(batches(7), 3, run, (t) => { text += t; });
    expect(code).toBe(0);
    expect(peak).toBe(3);
    expect(ran.sort()).toEqual(batches(7).map((b) => b.files[0]).sort());
    const order = [...text.matchAll(/out (f\d)\.ts/g)].map((m) => m[1]);
    expect(order).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6']);
  });

  it('a failed batch fails the lint, after every batch has run and printed', async () => {
    const ran = [];
    const run = async (files) => { ran.push(files[0]); await tick(); return { status: files[0] === 'f2.ts' ? 1 : 0, signal: null, output: '' }; };
    let text = '';
    expect(await runBatchesConcurrently(batches(5), 2, run, (t) => { text += t; })).toBe(1);
    expect(ran).toHaveLength(5);
    expect(text).toContain('> eslint batch b2 failed (exit 1)');
  });

  it('a killed batch or a spawn error fails the lint', async () => {
    const killed = async (files) => ({ status: null, signal: files[0] === 'f1.ts' ? 'SIGKILL' : null, output: '' });
    expect(await runBatchesConcurrently(batches(3), 2, killed, () => {})).toBe(1);
    const thrown = async (files) => (files[0] === 'f0.ts' ? { status: 1, signal: null, output: 'Error: spawn ENOMEM\n' } : { status: 0, signal: null, output: '' });
    expect(await runBatchesConcurrently(batches(3), 3, thrown, () => {})).toBe(1);
  });

  it('a status of 2 (ESLint config or crash) is passed through', async () => {
    const run = async () => ({ status: 2, signal: null, output: '' });
    expect(await runBatchesConcurrently(batches(2), 2, run, () => {})).toBe(2);
  });
});
