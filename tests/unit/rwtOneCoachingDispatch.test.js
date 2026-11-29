 // @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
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
  it('limits test-only postimages to the two reviewed specs and their exact served frontend', () => {
    const { acceptedSourcePins } = createRequire(import.meta.url)('../../tools/cloud-test/scripts/validate_rwt_release_binding.cjs');
    const served = 'b744c061d1c98c8e5f7bb0b63a24c7e0f93647f9';
    const openMic = 'tests/live/rwt-open-mic-first-session.live.spec.ts';
    const unrelated = 'tests/billing/user-journey/deletionReceipt.mjs';
    const approved = '9d459156013f64be5dd41461f5b46b955a79666188fafab32593583eaec645d6';
    expect(acceptedSourcePins(served, openMic, unrelated)).toEqual([approved]);
    expect(acceptedSourcePins(served, selection.DIAGNOSTIC_SPEC, unrelated)).toEqual([approved]);
    expect(acceptedSourcePins(served, openMic, unrelated)).not.toContain('0'.repeat(64));
    expect(acceptedSourcePins('a'.repeat(40), openMic, unrelated)).toEqual([]);
    expect(acceptedSourcePins(served, 'tests/live/rwt-products-navigation.live.spec.ts', unrelated)).toEqual([]);
    expect(acceptedSourcePins(served, openMic, 'frontend/src/example.ts')).toEqual([]);
    expect(acceptedSourcePins(served, openMic, 'backend/supabase/functions/get-ai-suggestions/index.ts')).toEqual([]);
  });
  it('admits only exact runner postimages against an unchanged served ancestor', () => {
    const require = createRequire(import.meta.url);
    const binding = require('../../tools/cloud-test/scripts/validate_rwt_release_binding.cjs');
    const cwd = mkdtempSync(resolve(tmpdir(), 'one-coaching-served-ancestor-'));
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null',
      '-c', 'commit.gpgsign=false', '-c', 'user.name=Offline fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const write = (path, bytes) => {
      const f = resolve(cwd, path);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, bytes);
    };
    const snapshot = (message) => {
      git('add', '-A');
      git('commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };
    try {
      git('init', '-q');
      write('frontend/src/example.ts', '// same product');
      const base = snapshot('served ancestor');
      const proofPaths = ['scripts/rwt-one-coaching-dispatch.mjs', 'tests/unit/rwtOneCoachingDispatch.test.js',
        'tests/unit/modelComparisonRunAuthority.test.js'];
      for (const path of proofPaths) write(path, readFileSync(path));
      let head = snapshot('tested runner and contracts');
      const run = () => binding.verify({ ...selection, DIAGNOSTIC_RELEASE: base, GITHUB_SHA: head }, cwd);
      expect(run()).toMatchObject({ kind: 'rwt-diagnostic-source-compatible-not-release-qualification', changedProofPaths: 3 });
      for (const path of proofPaths) {
        write(path, Buffer.concat([readFileSync(path), Buffer.from('\n// unreviewed bytes\n')]));
        head = snapshot('drifted proof bytes');
        expect(run).toThrow('DIAGNOSTIC_TEST_SOURCE_PIN_DIFFERS');
        git('reset', '--hard', 'HEAD^');
      }
      write('frontend/src/example.ts', '// changed product');
      head = snapshot('changed product');
      expect(run).toThrow('PRODUCT_OR_LIVE_TEST_SOURCE_DIFFERS');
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
