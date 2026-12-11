import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

// #1311 contract. TWO layers are frozen here:
//  (A) the bounded, FAIL-CLOSED network apt steps (used only as the fallback when apt-bundle != 'true'), and
//  (B) the prefetch experiment: download the COMPLETE apt bundle ONCE (retry only the safe download-only
//      phase), then install on every shard OFFLINE with mirror downloads disabled, at restored 4-wide.
// This test makes a future edit unable to silently reintroduce an unbounded apt phase, an apt retry-after-
// kill, a shard mirror call, a broad cache restore-key, or a non-fail-closed bundle install.
const root = process.cwd();
const readText = (p) => readFileSync(resolve(root, p), 'utf8');
const actionText = readText('.github/actions/setup-environment/action.yml');
const actionDoc = yaml.load(actionText);
const steps = actionDoc.runs.steps;
const stepByName = (name) => steps.find((s) => s.name === name);
const ci = yaml.load(readText('.github/workflows/ci.yml'));
const prefetch = readText('scripts/ci/apt-prefetch.sh');
const offline = readText('scripts/ci/apt-install-offline.sh');

// ── (A) retained bounded, fail-closed NETWORK apt fallback ───────────────────────────────────────────────
const APT_STEPS = [
  'Install System Dependencies (Canvas/Sharp)',
  'Install Playwright system deps (apt)',
];
describe.each(APT_STEPS)(
  'network apt fallback "%s": bounded, fail-closed, bundle-gated (#1311)',
  (name) => {
    const step = stepByName(name);
    it('is Linux-gated and SKIPS when the prefetch bundle is used (apt-bundle == true)', () => {
      expect(step).toBeTruthy();
      expect(step.if).toContain("runner.os == 'Linux'");
      expect(step.if).toContain("inputs.apt-bundle != 'true'");
    });
    it('wraps apt in a bounded `timeout`, fail-closed, distinct 124/137, no retry loop, no dpkg repair', () => {
      expect(step.run).toMatch(/timeout(\s+-k\s+\d+)?\s+\d+\b/);
      expect(step.run).toMatch(/exit\s+\$rc/);
      expect(step.run).toMatch(/124/);
      expect(step.run).toMatch(/137/);
      expect(step.run).not.toMatch(/\buntil\b|\bfor\s+i\b|&&\s*break/);
      expect(step.run).not.toMatch(/dpkg\s+--configure/);
    });
  },
);

// ── (B) prefetch experiment ──────────────────────────────────────────────────────────────────────────────
describe('prefetch: deps-prep job downloads the bundle once (#1311)', () => {
  const job = ci.jobs['deps-prep'];
  it('exists and the e2e shards depend on it; the unit shards do not wait for it (#8)', () => {
    expect(job).toBeTruthy();
    expect(ci.jobs['e2e'].needs).toContain('deps-prep');
    // #8: canvas 3 installs its prebuilt binary, so the unit shards need no apt headers and start without the bundle.
    expect(ci.jobs['unit-shard'].needs).not.toContain('deps-prep');
  });
  it('cache key is EXACT with NO broad restore-key', () => {
    const cacheStep = job.steps.find(
      (s) => s.id === 'apt-bundle-cache' || (s.uses || '').includes('actions/cache'),
    );
    expect(cacheStep).toBeTruthy();
    expect(cacheStep.with.key).toMatch(/noble/); // Ubuntu release pinned into the key
    expect(cacheStep.with.key).toContain('runner.arch');
    expect(cacheStep.with['restore-keys']).toBeUndefined();
  });
  it('uploads the bundle fail-closed (error if empty)', () => {
    const up = job.steps.find((s) => (s.uses || '').includes('upload-artifact'));
    expect(up.with['if-no-files-found']).toBe('error');
  });
});

describe('prefetch script: retry ONLY around --download-only; never dpkg install (#1311)', () => {
  it('pins to the standard Ubuntu archive (intended rewrite target, not sed escape representation)', () => {
    // Assert the INTENDED outcome — the prep rewrites the source to the standard archive — rather than
    // coupling to how sed happens to escape the azure source token.
    expect(prefetch).toMatch(/https?:\/\/archive\.ubuntu\.com\/ubuntu/);
  });
  it('derives the Playwright manifest from install-deps --dry-run (not a stale hard-coded list)', () => {
    expect(prefetch).toContain('playwright install-deps chromium --dry-run');
  });
  it('uses --download-only, bounds each attempt with timeout, and the ONLY retry is the download-only phase', () => {
    expect(prefetch).toContain('--download-only');
    expect(prefetch).toMatch(/timeout -k 30 300/);
    // the retry helper wraps download-only exclusively
    expect(prefetch).toMatch(/download_only\(\)\s*\{[^}]*--download-only/);
  });
  it('every REAL prep-phase apt-get install is download-only; no dpkg install/configure', () => {
    // Inspect actual executable command lines — exclude manifest-parser text (grep/sed over --dry-run
    // output that merely quotes the string "apt-get install"). A real invocation runs the command;
    // parser lines pipe/rewrite a captured string.
    const realAptInstall = prefetch
      .split('\n')
      .filter((l) => !/^\s*#/.test(l)) // drop comment lines
      .filter((l) => /(^|[;&|]|\bsudo\b|\btimeout\b)[^'"]*\bapt-get install\b/.test(l))
      .filter((l) => !/\bgrep\b|\bsed\b/.test(l)); // drop manifest-parser lines
    expect(realAptInstall.length).toBeGreaterThan(0);
    for (const line of realAptInstall) expect(line).toContain('--download-only');
    // and no dpkg install/configure transaction in prep
    expect(prefetch).not.toMatch(/dpkg\s+-i\b|dpkg\s+--configure/);
  });
  it('builds a local flat apt repository index (dpkg-scanpackages -> Packages) and an image manifest', () => {
    expect(prefetch).toContain('dpkg-scanpackages');
    expect(prefetch).toContain('Packages');
    expect(prefetch).toContain('image.manifest');
    expect(prefetch).toMatch(/ImageOS|ImageVersion/);
  });
  it('reports index shape as DIAGNOSTIC only — no representation-level blockers (classification/preinstalled/stanza/Filename gates)', () => {
    expect(prefetch).toMatch(/diagnostic/);
    expect(prefetch).not.toContain('preinstalled.manifest');
    expect(prefetch).not.toMatch(/neither bundled nor image-satisfied/);
    expect(prefetch).not.toMatch(/does not resolve under repo root/);
  });
});

describe('local-repository install: file:-only, image/checksum gated, no retry/repair (#1311)', () => {
  it('resolves via apt against a LOCAL flat file: repository (not raw --no-download file install)', () => {
    expect(offline).toMatch(/deb \[trusted=yes\] file:\/\//);
    expect(offline).toContain('Dir::Etc::sourcelist');
    expect(offline).toContain('Dir::Etc::sourceparts');
    expect(offline).toContain('apt-get');
  });
  it('isolates ALL apt paths absolutely: sourcelist/sourceparts/lists are dedicated (no relative path, no runner /var/lib/apt/lists)', () => {
    // absolute base (no relative path passed to Dir::Etc::sourcelist -> apt would resolve it against /etc/apt)
    expect(offline).toMatch(/BUNDLE_ABS="\$\(cd "\$BUNDLE" && pwd\)"/);
    expect(offline).toContain('Dir::State::lists');           // dedicated lists dir isolation
    expect(offline).not.toMatch(/Dir::Etc::sourceparts=\/dev\/null/); // must be a dedicated dir, not /dev/null
    expect(offline).toMatch(/mkdir -p "\$SRCPARTS" "\$LISTS/); // dedicated empty dirs (+ partial child)
  });
  it('SOLE functional proof: apt --simulate resolves the complete manifest, then real install under the SAME opts — no proxy scaffolding', () => {
    expect(offline).toMatch(/--simulate .*install \$PKGS/);   // simulate the complete frozen manifest
    expect(offline).toMatch(/-y install \$PKGS/);             // real install (same isolated opts)
    // the stripped representation-level guards must be GONE:
    expect(offline).not.toContain('preinstalled.manifest');
    expect(offline).not.toContain('apt-cache');
    expect(offline).not.toMatch(/did not load|non-empty index/);
    expect(offline).not.toContain('dpkg-query');
  });
  it('enforces network isolation: fails on any http/https or Azure/archive mirror in source or apt output', () => {
    expect(offline).toContain('https?://');
    expect(offline).toContain('archive.ubuntu.com');
    expect(offline).toContain('NETWORK ISOLATION VIOLATED');
    // must NOT use Debug::NoLocking as a network-isolation proof
    expect(offline).not.toContain('Debug::NoLocking');
  });
  it('gates on DISTRIBUTION (family/codename/arch/playwright), treats ImageVersion as provenance-only, uses --no-remove, fails closed', () => {
    expect(offline).toMatch(/distribution mismatch/i);       // loosened gate replaces exact-ImageVersion equality
    // #1313 INVERTED. This previously asserted ImageVersion was 'NOT gated' — it encoded the defect: a
    // bundle prefetched on one runner image reached a shard running a newer one, whose -dev packages pin
    // exact-equal runtime deps, and apt died with "held broken packages" before any test ran. Equality is
    // now enforced UPSTREAM by apt-install.sh, so this script may only ever run on a matching image.
    expect(offline).not.toContain('NOT gated');
    expect(offline).toContain('UPSTREAM by apt-install.sh');
    expect(offline).not.toContain('image mismatch');         // the exact-image-build proxy gate is gone
    expect(offline).toContain('sha256sum -c');               // checksum integrity retained
    // apt-native --no-remove on BOTH the simulation and the real install (no removals/downgrades to force a fit)
    expect((offline.match(/--no-remove/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(offline).toMatch(/::error::/);
    expect(offline).toMatch(/exit 1/);
  });
  it('never calls playwright install-deps, never retries, never repairs dpkg, never wraps install in timeout', () => {
    expect(offline).not.toContain('playwright install-deps');
    expect(offline).not.toMatch(/\buntil\b|\bfor\s+i\b|&&\s*break/);
    expect(offline).not.toMatch(/dpkg\s+--configure/);
    expect(offline).not.toMatch(/timeout\s+-k/);
  });
});

describe('shards consume the bundle offline (#1311)', () => {
  it('the action skips the network apt steps and runs the offline install under apt-bundle', () => {
    // The step is no longer unconditionally offline — on an image mismatch it takes the bounded
    // compatibility path — so it no longer claims to be, and the action calls the dispatcher that decides.
    expect(stepByName('Install apt deps (image-gated: offline bundle, else bounded compatibility)')).toBeTruthy();
    expect(actionText).toContain('scripts/ci/apt-install.sh');
    expect(actionText, 'the shard must not bypass the image gate').not.toMatch(/run: bash scripts\/ci\/apt-install-offline\.sh/);
  });
  it('unit shards install no apt packages (#8); e2e shards request the playwright bundle', () => {
    const unitSetup = ci.jobs['unit-shard'].steps.find((s) => s.name === 'Setup Environment');
    const e2eSetup = ci.jobs['e2e'].steps.find((s) => s.name === 'Setup Environment');
    expect(unitSetup.with['apt-bundle']).toBeUndefined();
    expect(unitSetup.with['apt-bundle-manifest']).toBeUndefined();
    expect(unitSetup.with['install-native-deps']).toBe('false');
    // #8: with no apt headers, the shard proves canvas is the prebuilt binary before any test runs.
    const unitSteps = ci.jobs['unit-shard'].steps.map((s) => s.name);
    expect(unitSteps.indexOf('Verify Canvas Prebuilt Binary Loads')).toBe(unitSteps.indexOf('Setup Environment') + 1);
    expect(unitSteps.indexOf('Verify Canvas Prebuilt Binary Loads')).toBeLessThan(unitSteps.indexOf('Run Unit Shard Execution'));
    expect(e2eSetup.with['apt-bundle']).toBe('true');
    expect(e2eSetup.with['apt-bundle-manifest']).toBe('playwright');
  });
});

describe('U3 uses the reviewed same-run dependency bundle', () => {
  const producer = ci.jobs['u3-deps-prep'];
  const consumer = ci.jobs['cross-page-evidence'];
  const reviewedRef = '${{ inputs.reviewed_sha || github.event.pull_request.head.sha }}';

  it('checks out the identical reviewed SHA in producer and consumer before preparing or installing', () => {
    expect(producer, 'U3 must produce its own reviewed bundle').toBeDefined();
    for (const job of [producer, consumer]) {
      const checkout = job.steps.find((step) => step.uses === 'actions/checkout@v6');
      expect(checkout.with.ref).toBe(reviewedRef);
      const validate = job.steps.find((step) => step.name === 'Validate exact reviewed SHA');
      expect(validate.env.REVIEWED_SHA).toBe(reviewedRef);
      expect(validate.run).toContain('git rev-parse HEAD');
      expect(validate.run).toContain('test "$ACTUAL_SHA" = "$REVIEWED_SHA"');
      expect(job.steps.indexOf(validate)).toBeLessThan(job.steps.findIndex((step) => step.name === 'Setup Environment'));
    }
  });

  it('blocks the consumer when preparation fails and retains both job backstops', () => {
    expect(consumer.needs).toEqual(['u3-deps-prep']);
    expect(producer.if).toContain("github.event_name == 'pull_request'");
    expect(producer.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(producer['timeout-minutes']).toBe(ci.jobs['deps-prep']['timeout-minutes']);
    expect(consumer['timeout-minutes']).toBe(30);
    expect(consumer.if).toBeUndefined();
    for (const job of [producer, consumer]) {
      expect(job['continue-on-error']).toBeUndefined();
      for (const step of job.steps) expect(step['continue-on-error']).toBeUndefined();
    }
  });

  it('reuses the exact image, lockfile and prefetch-source cache identity without broad restores', () => {
    expect(producer, 'U3 needs an identity-bound bundle producer').toBeDefined();
    const cache = producer.steps.find((step) => step.id === 'apt-bundle-cache');
    const reference = ci.jobs['deps-prep'].steps.find((step) => step.id === 'apt-bundle-cache');
    expect(cache.uses).toBe(reference.uses);
    expect(cache.with).toEqual(reference.with);
    expect(cache.with['restore-keys']).toBeUndefined();
    expect(producer.steps.find((step) => step.id === 'img').run)
      .toBe(ci.jobs['deps-prep'].steps.find((step) => step.id === 'img').run);
    const download = producer.steps.find((step) => step.name === 'Prefetch apt dependency bundle (download-only, one retry)');
    expect(download.if).toBe("steps.apt-bundle-cache.outputs.cache-hit != 'true'");
    expect(download.run).toBe('bash scripts/ci/apt-prefetch.sh apt-bundle');
    expect(producer.steps.find((step) => step.name === 'Setup Environment').with)
      .toEqual(ci.jobs['deps-prep'].steps.find((step) => step.name === 'Setup Environment').with);
  });

  it('installs the playwright manifest via the existing fail-closed same-run artifact path', () => {
    const setup = consumer.steps.find((step) => step.name === 'Setup Environment');
    expect(setup.with['apt-bundle']).toBe('true');
    expect(setup.with['apt-bundle-manifest']).toBe('playwright');
    expect(setup.with['install-playwright']).toBe('true');
    const upload = producer.steps.find((step) => step.uses === 'actions/upload-artifact@v6');
    expect(upload.with.name).toBe(setup.with['apt-bundle-artifact']);
    expect(upload.with.path).toBe('apt-bundle');
    expect(upload.with['if-no-files-found']).toBe('error');
    expect(upload.with['retention-days']).toBe(1);
    const download = stepByName('Download prefetched apt bundle');
    expect(download.with.name).toBe('${{ inputs.apt-bundle-artifact }}');
    for (const key of ['run-id', 'repository', 'github-token', 'pattern', 'merge-multiple']) {
      expect(download.with[key]).toBeUndefined();
    }
  });

  it('retains the production build, exact U3 matrix and SHA-bound evidence upload', () => {
    expect(consumer.steps.find((step) => step.name === 'Build production app').run).toBe('pnpm ci:build');
    const matrix = consumer.steps.find((step) => step.name === 'Run U3 evidence matrix');
    expect(matrix.run).toBe('pnpm exec playwright test tests/e2e/progress-cross-page.e2e.spec.ts --project=full-suite --reporter=line');
    expect(matrix.env.STT_ENGINE).toBe('mock');
    const capture = consumer.steps.find((step) => step.name === 'Collect approved screenshots and sanitized manifest');
    expect(capture.env.REVIEWED_SHA).toBe(reviewedRef);
    expect(capture.run).toContain('sha256');
    expect(capture.run).toContain('exit 1');
    const upload = consumer.steps.find((step) => step.name === 'Upload U3 review evidence');
    expect(upload.with.name).toContain(reviewedRef);
    expect(upload.with['if-no-files-found']).toBe('error');
  });
});

describe.each(['unit-shard', 'e2e'])(
  'ci.yml "%s": 4-wide default concurrency + job backstop retained (#1311)',
  (job) => {
    it('has NO max-parallel throttle (restored 4-wide/default)', () => {
      expect(ci.jobs[job].strategy['max-parallel']).toBeUndefined();
    });
    it('keeps a job-level timeout-minutes backstop', () => {
      expect(typeof ci.jobs[job]['timeout-minutes']).toBe('number');
    });
  },
);
