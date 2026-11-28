 // @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { oneCoachingDiagnostic, verifyOneCoachingConsumers } from '../../scripts/rwt-one-coaching-dispatch.mjs';

const selection = {
  ONE_COACHING_DIAGNOSTIC: 'ONE-REAL-COACHING-REQUEST',
  SELECTED_GATE: 'gate-3-dast',
  DIAGNOSTIC_SPEC: 'tests/live/rwt-focus-points-partial.live.spec.ts',
  DIAGNOSTIC_GREP: 'partial fixture — one paraphrased and one absent point',
  RWT_PRACTICE_CONSENT: 'save_on',
  COMPARISON_CELL: 'none',
};
describe('closed one-coaching diagnostic selector', () => {
  it('omitted input leaves the original gate unchanged', () => expect(oneCoachingDiagnostic({})).toBe(false));
  it('permits only the two specific Gate 3 paths with their intended consent', () => {
    expect(oneCoachingDiagnostic(selection)).toBe(true);
    expect(oneCoachingDiagnostic({ ...selection, DIAGNOSTIC_SPEC: 'tests/live/rwt-open-mic-first-session.live.spec.ts',
      RWT_PRACTICE_CONSENT: 'save_on_coaching_on', DIAGNOSTIC_GREP: 'a new person completes a first Open Mic session end to end' })).toBe(true);
  });
  it.each([
    { SELECTED_GATE: 'all' }, { ONE_COACHING_DIAGNOSTIC: '1' }, { DIAGNOSTIC_SPEC: '' },
    { DIAGNOSTIC_SPEC: 'tests/live/stripe-checkout.live.spec.ts' }, { DIAGNOSTIC_GREP: '.*' },
    { RWT_PRACTICE_CONSENT: 'save_on_coaching_on' }, { PAID_LAUNCH: 'true' },
    { COMPARISON_CELL: 'v2:base.en/focus_points' }, { RWT_J1D_LEG: 'J1D-ON-J1A' }, { RWT_J8_RUNNER: 'J8-PARENT-RUNNER' },
  ])('refuses an out-of-scope selection %o', (patch) => expect(() => oneCoachingDiagnostic({ ...selection, ...patch }))
    .toThrow('ONE_COACHING_DIAGNOSTIC_SELECTOR_REFUSED'));
  it('requires a bound spec and enforcement helper; old, missing or altered runtime bytes are refused', () => {
    const spec = selection.DIAGNOSTIC_SPEC;
    const helper = 'tests/live/helpers/single-coaching-runtime.ts';
    const current = { [spec]: Buffer.from('new consumer'), [helper]: Buffer.from('request boundary') };
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    const profiles = { [spec]: { [spec]: digest(current[spec]), [helper]: digest(current[helper]) } };
    expect(() => verifyOneCoachingConsumers(spec, path => current[path], profiles)).not.toThrow();
    for (const changes of [{ [spec]: Buffer.from('old test ignores mode') }, { [helper]: undefined }, { [helper]: Buffer.from('changed') }]) {
      const read = path => ({ ...current, ...changes })[path];
      expect(() => verifyOneCoachingConsumers(spec, read, profiles)).toThrow('ONE_COACHING_DIAGNOSTIC_CONSUMER_DIFFERS');
    }
    expect(() => verifyOneCoachingConsumers(spec, path => current[path], { [spec]: { [spec]: digest(current[spec]) } }))
      .toThrow('ONE_COACHING_DIAGNOSTIC_CONSUMERS_UNREVIEWED');
  });
  it('CLI emits no enable bit and exits nonzero when selected consumer bytes are not available', () => {
    const cwd = mkdtempSync(resolve(tmpdir(), 'one-coaching-incomplete-'));
    try {
      const result = spawnSync(process.execPath, [resolve('scripts/rwt-one-coaching-dispatch.mjs')],
        { cwd, env: { ...selection, PATH: process.env.PATH }, encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('ONE_COACHING_DIAGNOSTIC_CONSUMER_DIFFERS');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  it('exports the flag only inside the single-spec diagnostic step before Playwright', () => {
    const workflow = readFileSync(new URL('../../.github/workflows/rc-gates.yml', import.meta.url), 'utf8');
    const start = workflow.indexOf('Run DAST Live Gate (DIAGNOSTIC single spec');
    const end = workflow.indexOf('\n      - name:', start + 1);
    const stage = workflow.slice(start, end);
    expect(stage).toContain('RWT_RUN_SCOPE: diagnostic');
    expect(stage).toContain('--retries=0 --repeat-each=1 --workers=1');
    expect(workflow).toContain('reject-invalid-one-coaching-gate:');
    expect(workflow).toContain('one_coaching="$(node scripts/rwt-one-coaching-dispatch.mjs)" || exit 1');
    expect(stage).toContain(`[ -n "$ONE_COACHING_DIAGNOSTIC" ] && [ "$RWT_ONE_SAVED_COACHING_DIAGNOSTIC" != '1' ]`);
    expect(stage.indexOf('node scripts/rwt-one-coaching-dispatch.mjs')).toBeGreaterThan(0);
    expect(stage.indexOf('node scripts/rwt-one-coaching-dispatch.mjs')).toBeLessThan(stage.indexOf('pnpm exec playwright'));
  });
});
