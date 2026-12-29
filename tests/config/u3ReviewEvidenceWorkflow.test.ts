import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const runner = readFileSync('scripts/test-audit.sh', 'utf8');
const playwright = readFileSync('playwright.config.ts', 'utf8');
const spec = readFileSync('tests/e2e/progress-cross-page.e2e.spec.ts', 'utf8');

describe('#1047 cross-page evidence is produced by the required E2E lane once', () => {
  it('keeps the full-suite spec in the ordinary four-shard execution and required report', () => {
    expect(ci.jobs['u3-deps-prep']).toBeUndefined();
    expect(ci.jobs['cross-page-evidence']).toBeUndefined();
    expect(ci.on.workflow_dispatch.inputs.reviewed_sha).toBeUndefined();
    expect(ci.jobs.e2e.strategy.matrix.shard).toEqual([1, 2, 3, 4]);
    const step = ci.jobs.e2e.steps.find((s: { name: string }) => s.name === 'Run E2E Test Shard');
    expect(step.run).toContain('pnpm ci:test');
    expect(step.env.STT_ENGINE).toBe('mock');
    expect(runner).toContain('--project=full-suite --no-deps --shard=');
    expect(playwright).toContain("testMatch: ['tests/e2e/**/*.spec.ts']");
    expect(playwright).not.toContain('progress-cross-page');
    expect(ci.jobs.report.needs).toContain('e2e');
    expect(ci.jobs['merge-qualification'].needs).toContain('e2e');
  });

  it('publishes the same five surfaces across all three viewports via the existing shard uploader', () => {
    const upload = ci.jobs.e2e.steps.find((s: { name: string }) => s.name === 'Upload UX Review Screenshots');
    expect(upload.with.path.split('\n')).toContain('test-results/1047-u3-cross-page/*.png');
    expect(upload.with.name).toContain('ux-review-screenshots-shard-');
    expect(upload.with['retention-days']).toBe(1);
    expect(spec).toContain("const SHOTS = 'test-results/1047-u3-cross-page'");
    expect([...spec.matchAll(/screenshotMatrix\(page, '([^']+)'\)/g)].map(match => match[1]).sort())
      .toEqual(['history', 'marketing', 'practice', 'review-progress', 'session']);
    for (const viewport of ['mobile-320', 'tablet-768', 'desktop-1280']) expect(spec).toContain(viewport);
  });
});
