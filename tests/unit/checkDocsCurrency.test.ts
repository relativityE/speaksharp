// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BaselineNotAncestorError, emergencyWaiver, measureCurrency, recordedBaseline, report, reportLines, stalenessVerdict } from '../../scripts/check-docs-currency.mjs';

/**
 * The real-history half of the #1258 currency guard, against a deterministic throwaway repository: the unit suite
 * that the evidence harness re-executes cannot read Git, so this CLI owns baseline existence, ancestry, the explicit
 * origin/main and the distance (PO option A: 1-4 behind warn, the 5th blocks; a PR counts its own prospective squash).
 */
const repos: string[] = [];
afterEach(() => { for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'docs-currency-'));
  repos.push(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(dir, 'product_release'));
  const commit = (message: string) => { git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  const record = (baseline: string) => {
    writeFileSync(path.join(dir, 'product_release/RELEASE_STATUS.md'),
      `# Status\n<!-- CURRENCY-BLOCK\nbaseline: ${baseline}\ndeployed-release: ${baseline}\n-->\n`);
  };
  const publishMain = () => git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'main'));
  return { dir, git, commit, record, publishMain };
}
// `ref` is GITHUB_REF: only a run whose checkout IS main is judged as-is; anything else (a pull request, a merge queue,
// a manual dispatch on a PR branch) is judged as the squash it would add.
const measure = (dir: string, ref = 'refs/heads/main') => measureCurrency({ cwd: dir, ref });

describe('release-docs currency CLI on real history', () => {
  it('pins the policy boundaries with literal counts: 0 quiet, 1-4 warn and count down, 5 blocks', () => {
    expect(stalenessVerdict(0)).toEqual({ verdict: 'current', warnings: 0, remaining: 4 });
    expect(stalenessVerdict(1)).toEqual({ verdict: 'warn', warnings: 1, remaining: 3 });
    expect(stalenessVerdict(3)).toEqual({ verdict: 'warn', warnings: 3, remaining: 1 });
    expect(stalenessVerdict(4)).toEqual({ verdict: 'warn', warnings: 4, remaining: 0 });
    expect(stalenessVerdict(5).verdict).toBe('block');
    expect(stalenessVerdict(26).verdict).toBe('block');
  });

  it('measures the checked-out mainline on main: 0, 1, 4 and 5 commits behind', () => {
    const r = repo();
    const baseline = r.commit('baseline');
    r.record(baseline);
    r.publishMain();
    expect(measure(r.dir)).toMatchObject({ distance: 0, verdict: 'current' });
    r.commit('one'); r.publishMain();
    expect(measure(r.dir)).toMatchObject({ distance: 1, verdict: 'warn', remaining: 3 });
    r.commit('two'); r.commit('three'); r.commit('four'); r.publishMain();
    expect(measure(r.dir)).toMatchObject({ distance: 4, verdict: 'warn', remaining: 0 });
    r.commit('five'); r.publishMain();
    expect(measure(r.dir)).toMatchObject({ distance: 5, verdict: 'block' });
    expect(report(measure(r.dir), 'release').exitCode).toBe(1);
  });

  it('judges a pull request as its prospective squash on the live base, ignoring the topic branch\'s own commits', () => {
    const r = repo();
    const baseline = r.commit('baseline');
    r.record(baseline);
    for (const n of [1, 2, 3, 4]) r.commit(`main ${n}`);
    r.publishMain();
    r.git('checkout', '-q', '-b', 'topic');
    for (const n of [1, 2, 3, 4, 5, 6]) r.commit(`topic ${n}`);
    // 4 behind on main + this PR's one squash = the 5th: blocked BEFORE it lands. Six topic commits do not count.
    expect(measure(r.dir, 'refs/pull/7/merge')).toMatchObject({ behind: 4, distance: 5, verdict: 'block' });
    expect(measure(r.dir, 'refs/heads/main')).toMatchObject({ distance: 4, verdict: 'warn' });
    // Review of #2000 at bddc7cbd: a manual full-lane dispatch on the PR branch is the same prospective squash.
    expect(measure(r.dir, 'refs/heads/topic')).toMatchObject({ distance: 5, verdict: 'block' });
    expect(measure(r.dir, 'refs/heads/gh-readonly-queue/main/pr-7-abc')).toMatchObject({ distance: 5, verdict: 'block' });
  });

  it('a docs refresh PR recording the live tip passes with one warning (its own squash), however long its branch', () => {
    const r = repo();
    r.commit('old'); r.commit('main tip');
    const tip = r.git('rev-parse', 'HEAD');
    r.publishMain();
    r.git('checkout', '-q', '-b', 'refresh');
    r.record(tip);
    for (const n of [1, 2, 3]) r.commit(`refresh ${n}`);
    expect(measure(r.dir, 'refs/pull/7/merge')).toMatchObject({ behind: 0, distance: 1, verdict: 'warn', remaining: 3 });
    expect(report(measure(r.dir, 'refs/pull/7/merge'), 'pr').line).toMatch(/^::warning title=Stale release docs::.*1 commit once this change lands.*warning 1 of 4; 3 left/);
  });

  it('fails closed: a baseline that is not a commit, not an ancestor, or unmeasurable without origin/main', () => {
    const r = repo();
    r.commit('root');
    r.publishMain();
    r.record('0'.repeat(40));
    expect(() => measure(r.dir)).toThrow(/is not a commit in this repository/);

    r.git('checkout', '-q', '-b', 'side');
    const side = r.commit('side only');
    r.git('checkout', '-q', 'main');
    r.record(side);
    expect(() => measure(r.dir)).toThrow(/is not an ancestor of this checkout/);

    const onMain = r.git('rev-parse', 'main');
    r.record(onMain);
    r.git('checkout', '-q', 'side');
    r.record(side);
    // An ancestor of HEAD that main never received is still refused: the board must name a mainline commit.
    expect(() => measure(r.dir)).toThrow(/is not an ancestor of origin\/main/);

    r.git('checkout', '-q', 'main');
    r.record(onMain);
    r.git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(() => measure(r.dir)).toThrow(/cannot resolve origin\/main/);
  });

  it('pr mode never fails on staleness: 5, 6 and 20 behind warn that the NEXT release will block (exit 0)', () => {
    for (const behind of [5, 6, 20]) {
      const r = repo();
      const baseline = r.commit('baseline');
      r.record(baseline);
      for (let n = 1; n <= behind; n++) r.commit(`main ${n}`);
      r.publishMain();
      const result = measure(r.dir);
      expect(result).toMatchObject({ distance: behind, verdict: 'block' });
      const pr = report(result, 'pr');
      expect(pr.exitCode).toBe(0);
      expect(pr.line).toMatch(/^::warning title=Stale release docs::/);
      expect(pr.line).toMatch(/will block the next frontend or Edge release/);
      // Negative control: the same measurement in release mode is a hard stop.
      const release = report(result, 'release');
      expect(release.exitCode).toBe(1);
      expect(release.line).toMatch(/^::error title=Stale release docs::/);
    }
  });

  it('pr mode keeps 1-4 behind as the ordinary counted-down warning', () => {
    const r = repo();
    const baseline = r.commit('baseline');
    r.record(baseline);
    r.commit('one'); r.publishMain();
    expect(report(measure(r.dir), 'pr')).toMatchObject({ exitCode: 0 });
    expect(report(measure(r.dir), 'pr').line).toMatch(/warning 1 of 4; 3 left/);
  });

  it('refuses an unknown or missing mode instead of guessing one', () => {
    const r = repo();
    const baseline = r.commit('baseline');
    r.record(baseline);
    r.publishMain();
    // @ts-expect-error: deliberately invalid
    expect(() => report(measure(r.dir), undefined)).toThrow(/mode must be pr or release/);
    // @ts-expect-error: deliberately invalid
    expect(() => report(measure(r.dir), 'ci')).toThrow(/mode must be pr or release/);
  });

  it('release mode binds to the exact authorized SHA and counts the commits that SHA ships', () => {
    const r = repo();
    const baseline = r.commit('baseline');
    r.record(baseline);
    for (const n of [1, 2, 3, 4, 5]) r.commit(`main ${n}`);
    r.publishMain();
    const head = r.git('rev-parse', 'HEAD');
    // A release ref is never a prospective squash, whatever GITHUB_REF says.
    expect(measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: head }))
      .toMatchObject({ behind: 5, prospective: false, distance: 5, verdict: 'block' });
    expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: baseline }))
      .toThrow(/checkout .* is not the authorized release SHA/);
    expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: '' }))
      .toThrow(/needs the exact 40-hex authorized release SHA/);
  });

  it('CLI: integrity errors fail in pr mode too; staleness does not; a missing --mode fails', () => {
    const cli = path.resolve(__dirname, '../../scripts/check-docs-currency.mjs');
    const run = (cwd: string, args: string[], env: Record<string, string> = {}) => {
      try {
        const out = execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8',
          env: { PATH: process.env.PATH ?? '', GITHUB_REF: 'refs/pull/7/merge', ...env } });
        return { code: 0, out };
      } catch (error) {
        const e = error as { status: number; stdout: string };
        return { code: e.status, out: e.stdout };
      }
    };
    const stale = repo();
    const baseline = stale.commit('baseline');
    stale.record(baseline);
    for (const n of [1, 2, 3, 4, 5, 6]) stale.commit(`main ${n}`);
    stale.publishMain();
    expect(run(stale.dir, ['--mode=pr'])).toMatchObject({ code: 0 });
    expect(run(stale.dir, ['--mode=pr']).out).toMatch(/will block the next frontend or Edge release/);
    expect(run(stale.dir, ['--mode=release'], { GITHUB_REF: 'refs/heads/main', EXPECTED_HEAD_SHA: stale.git('rev-parse', 'HEAD') }))
      .toMatchObject({ code: 1 });
    expect(run(stale.dir, [])).toMatchObject({ code: 1 });
    expect(run(stale.dir, []).out).toMatch(/--mode=pr or --mode=release is required/);

    const broken = repo();
    broken.commit('root');
    broken.publishMain();
    broken.record('0'.repeat(40));
    expect(run(broken.dir, ['--mode=pr'])).toMatchObject({ code: 1 });
    expect(run(broken.dir, ['--mode=pr']).out).toMatch(/Release docs currency unmeasured::.*is not a commit/);
  });

  // Sam (2026-12-04): an explicit Edge-only emergency staleness override, default off. It waives ONLY the age threshold,
  // is tied to the exact SHA, requires an incident reference or reason, and is recorded in the run summary.
  describe('Edge-only emergency docs-age waiver', () => {
    const SHA = 'c'.repeat(40);
    const valid = `WAIVE DOCS AGE FOR edge-functions AT ${SHA}: incident #2070 auth outage`;

    it('is off when empty, and parses only the exact Edge form for the exact SHA with a reason', () => {
      expect(emergencyWaiver({ waiver: '', operation: 'edge-functions', expectedSha: SHA })).toBe(null);
      expect(emergencyWaiver({ waiver: undefined, operation: 'frontend', expectedSha: SHA })).toBe(null);
      expect(emergencyWaiver({ waiver: valid, operation: 'edge-functions', expectedSha: SHA }))
        .toEqual({ sha: SHA, reason: 'incident #2070 auth outage' });
    });

    it.each([
      ['frontend can never use it', { waiver: valid, operation: 'frontend', expectedSha: SHA }, /only an edge-functions release/],
      ['a grant cannot use it', { waiver: valid, operation: 'claude-test-grant', expectedSha: SHA }, /only an edge-functions release/],
      ['another SHA', { waiver: valid, operation: 'edge-functions', expectedSha: 'd'.repeat(40) }, /must read exactly/],
      ['no reason', { waiver: `WAIVE DOCS AGE FOR edge-functions AT ${SHA}:`, operation: 'edge-functions', expectedSha: SHA }, /must read exactly/],
      ['a too-short reason', { waiver: `WAIVE DOCS AGE FOR edge-functions AT ${SHA}: oops`, operation: 'edge-functions', expectedSha: SHA }, /must read exactly/],
      ['a multi-line reason', { waiver: `${valid}\n::error::forged`, operation: 'edge-functions', expectedSha: SHA }, /must read exactly/],
      ['a loose format', { waiver: `waive docs for edge at ${SHA}: incident #2070 auth outage`, operation: 'edge-functions', expectedSha: SHA }, /must read exactly/],
    ])('refuses %s', (_name, input, error) => {
      expect(() => emergencyWaiver(input)).toThrow(error);
    });

    it('turns only a release-mode staleness BLOCK into a recorded waiver; ordinary releases still block', () => {
      const r = repo();
      const baseline = r.commit('baseline');
      r.record(baseline);
      for (const n of [1, 2, 3, 4, 5, 6]) r.commit(`main ${n}`);
      r.publishMain();
      const head = r.git('rev-parse', 'HEAD');
      const result = measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: head });
      const waiver = { sha: head, reason: 'incident #2070 auth outage' };
      expect(report(result, 'release').exitCode).toBe(1);
      const waived = report(result, 'release', waiver);
      expect(waived.exitCode).toBe(0);
      expect(waived.line).toMatch(/^::warning title=Stale release docs WAIVED::/);
      expect(waived.line).toContain(head);
      expect(waived.line).toContain('incident #2070 auth outage');
      // A waiver means nothing in pr mode, and is refused rather than ignored.
      expect(() => report(result, 'pr', waiver)).toThrow(/release mode only/);
    });

    it('CLI: Edge waiver passes a stale release; frontend with a waiver, and a broken baseline with a waiver, still fail', () => {
      const cli = path.resolve(__dirname, '../../scripts/check-docs-currency.mjs');
      const run = (cwd: string, env: Record<string, string>) => {
        try {
          return { code: 0, out: execFileSync(process.execPath, [cli, '--mode=release'], { cwd, encoding: 'utf8',
            env: { PATH: process.env.PATH ?? '', GITHUB_REF: 'refs/heads/main', ...env } }) };
        } catch (error) {
          const e = error as { status: number; stdout: string };
          return { code: e.status, out: e.stdout };
        }
      };
      const stale = repo();
      const baseline = stale.commit('baseline');
      stale.record(baseline);
      for (const n of [1, 2, 3, 4, 5, 6]) stale.commit(`main ${n}`);
      stale.publishMain();
      const head = stale.git('rev-parse', 'HEAD');
      const edgeWaiver = `WAIVE DOCS AGE FOR edge-functions AT ${head}: incident #2070 auth outage`;
      expect(run(stale.dir, { EXPECTED_HEAD_SHA: head, OPERATION: 'edge-functions' })).toMatchObject({ code: 1 });
      expect(run(stale.dir, { EXPECTED_HEAD_SHA: head, OPERATION: 'frontend' })).toMatchObject({ code: 1 });
      const waived = run(stale.dir, { EXPECTED_HEAD_SHA: head, OPERATION: 'edge-functions', DOCS_AGE_WAIVER: edgeWaiver });
      expect(waived.code).toBe(0);
      expect(waived.out).toMatch(/WAIVED/);
      expect(run(stale.dir, { EXPECTED_HEAD_SHA: head, OPERATION: 'frontend', DOCS_AGE_WAIVER: edgeWaiver })).toMatchObject({ code: 1 });

      const broken = repo();
      broken.commit('root');
      broken.publishMain();
      broken.record('0'.repeat(40));
      const brokenHead = broken.git('rev-parse', 'HEAD');
      const brokenRun = run(broken.dir, { EXPECTED_HEAD_SHA: brokenHead, OPERATION: 'edge-functions',
        DOCS_AGE_WAIVER: `WAIVE DOCS AGE FOR edge-functions AT ${brokenHead}: incident #2070 auth outage` });
      expect(brokenRun.code).toBe(1);
      expect(brokenRun.out).toMatch(/is not a commit/);
    });
  });

  // Sam (2026-12-07), design start #1920: an owner-approved, verified identical-tree squash may carry the baseline it
  // displaced. The authority's claim is re-proved on local Git; an unrelated or forged baseline, a changed tree, a wrong
  // parent or an unapproved rewrite (no claim) still fails, and every original commit the baseline missed still counts.
  describe('baseline carried across one approved identical-tree squash', () => {
    /** tag T <- c1 <- c2 <- c3 (displaced main); squash S = tree(c3) with sole parent T; main = S + `onTop` commits. */
    function squashed(onTop: number) {
      const r = repo();
      const parent = r.commit('tagged release');
      r.git('tag', 'v1.0.0', parent);
      const c1 = r.commit('one');
      const c2 = r.commit('two');
      const before = r.commit('three');
      const tree = r.git('rev-parse', `${before}^{tree}`);
      const after = r.git('commit-tree', tree, '-p', parent, '-m', 'owner-approved squash');
      r.git('update-ref', 'refs/heads/main', after);
      r.git('checkout', '-q', '-f', 'main');
      for (let n = 1; n <= onTop; n++) r.commit(`after squash ${n}`);
      r.publishMain();
      const claim = { before, after, parent, tree, source: 'test authority' };
      return { r, parent, c1, c2, before, after, tree, claim };
    }

    it('without an approved squash the displaced baseline still fails exactly as before', () => {
      const { r, c2 } = squashed(2);
      r.record(c2);
      expect(() => measure(r.dir)).toThrow(BaselineNotAncestorError);
      expect(() => measure(r.dir)).toThrow(/recorded baseline .* is not an ancestor of this checkout/);
    });

    it('carries the baseline and still counts every original commit it missed: squashed ones plus those on top', () => {
      const { r, c2, before, after, claim } = squashed(2);
      r.record(c2);
      // c3 was squashed after the baseline (1) + 2 commits on top of the squash = 3, never 0 because history was rewritten.
      const result = measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: claim });
      expect(result).toMatchObject({ behind: 3, distance: 3, verdict: 'warn', carried: { before, after, squashedAfterBaseline: 1 } });
      // A pull request still adds its own prospective squash.
      expect(measureCurrency({ cwd: r.dir, ref: 'refs/pull/7/merge', squash: claim })).toMatchObject({ distance: 4, verdict: 'warn' });
      const { exitCode, lines } = reportLines(result, 'pr');
      expect(exitCode).toBe(0);
      expect(lines[1]).toMatch(/^::notice title=Release docs baseline carried across an approved squash::/);
      expect(lines[1]).toContain(`${before.slice(0, 8)} -> ${after.slice(0, 8)}`);
      // Release mode counts what the authorized SHA ships, across the squash too, and still blocks the 5th.
      const head = r.git('rev-parse', 'HEAD');
      expect(measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: head, squash: claim }))
        .toMatchObject({ behind: 3, verdict: 'warn' });
      r.commit('four'); r.commit('five'); r.publishMain();
      const stale = measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', mode: 'release', expectedSha: r.git('rev-parse', 'HEAD'), squash: claim });
      expect(stale).toMatchObject({ behind: 5, verdict: 'block' });
      expect(report(stale, 'release').exitCode).toBe(1);
    });

    it('a baseline at the displaced main tip is current across the squash itself', () => {
      const { r, before, claim } = squashed(0);
      r.record(before);
      expect(measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: claim })).toMatchObject({ behind: 0, verdict: 'current' });
    });

    it('a changed tree is not carried, even with an approved claim', () => {
      const { r, c2, parent, claim } = squashed(0);
      r.record(c2);
      writeFileSync(path.join(r.dir, 'changed.txt'), 'not the approved tree\n');
      r.git('add', 'changed.txt');
      const changedTree = r.git('write-tree');
      const changed = r.git('commit-tree', changedTree, '-p', parent, '-m', 'rewrite that changed the tree');
      r.git('update-ref', 'refs/heads/main', changed); r.git('checkout', '-q', '-f', 'main'); r.publishMain();
      r.record(c2);
      expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: { ...claim, after: changed } }))
        .toThrow(/changed the tree/);
      // Nor can a forged claim smuggle the new tree in as the approved one.
      expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: { ...claim, after: changed, tree: changedTree } }))
        .toThrow(/changed the tree/);
    });

    it('a forged claim is refused: wrong parent, a squash not on main, an incomplete identity, a missing displaced main', () => {
      const { r, c1, c2, claim } = squashed(1);
      r.record(c2);
      const at = (squash: Record<string, unknown>) => () => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: squash as typeof claim });
      expect(at({ ...claim, parent: c1 })).toThrow(/does not have the single approved parent/);
      expect(at({ ...claim, tree: undefined })).toThrow(/incomplete identity/);
      expect(at({ ...claim, source: '' })).toThrow(/incomplete identity/);
      expect(at({ ...claim, before: 'e'.repeat(40) })).toThrow(/not available locally/);
      // A squash commit that exists but that main never took.
      const stray = r.git('commit-tree', claim.tree, '-p', claim.parent, '-m', 'unpublished squash');
      expect(at({ ...claim, after: stray })).toThrow(/is not an ancestor of this checkout|is not an ancestor of origin\/main/);
    });

    it('an unrelated baseline outside the squashed range still fails', () => {
      const { r, claim } = squashed(1);
      r.git('checkout', '-q', '-b', 'side', claim.parent);
      const side = r.commit('unrelated side commit');
      r.git('checkout', '-q', 'main');
      r.record(side);
      expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/heads/main', squash: claim })).toThrow(/is not inside the approved squash/);
    });

    it('CLI: when the squash authority refuses, the original ancestry error is kept and the run fails', () => {
      const { r, c2, before, after } = squashed(0);
      r.record(c2);
      const eventPath = path.join(r.dir, 'event.json');
      writeFileSync(eventPath, JSON.stringify({ forced: true, ref: 'refs/heads/main', before, after, created: false, deleted: false,
        repository: { full_name: 'relativityE/speaksharp' } }));
      const cli = path.resolve(__dirname, '../../scripts/check-docs-currency.mjs');
      let out = '';
      let code = 0;
      try {
        out = execFileSync(process.execPath, [cli, '--mode=pr'], { cwd: r.dir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '',
          GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'relativityE/speaksharp',
          GITHUB_EVENT_PATH: eventPath, GITHUB_SHA: after, TEST_EFFICACY_EVENT_BASE: 'f'.repeat(40) } });
      } catch (error) {
        const e = error as { status: number; stdout: string };
        code = e.status; out = e.stdout;
      }
      // A forced push that the trusted #1920 verifier cannot bind is a HOLD, never a carried baseline.
      expect(code).toBe(1);
      expect(out).toMatch(/Release docs currency unmeasured::recorded baseline .* is not an ancestor of this checkout, and no approved squash carries it: Unbound forced-main push/);
    });

    it('a branch still on the displaced history is not carried: it must take the squashed main first', () => {
      const { r, c2, before, claim } = squashed(1);
      r.git('checkout', '-q', '-b', 'old-topic', before);
      r.commit('topic on old history');
      r.record(c2);
      expect(() => measureCurrency({ cwd: r.dir, ref: 'refs/pull/7/merge', squash: claim }))
        .toThrow(/approved squash .* is not an ancestor of this checkout/);
    });
  });

  it('reads only the fixed-field block, and refuses a missing or malformed baseline', () => {
    expect(recordedBaseline(`<!-- CURRENCY-BLOCK\nbaseline: ${'a'.repeat(40)}\n-->`)).toBe('a'.repeat(40));
    expect(() => recordedBaseline('baseline: ' + 'a'.repeat(40))).toThrow(/no 40-hex/);
    expect(() => recordedBaseline('<!-- CURRENCY-BLOCK\nbaseline: abc123\n-->')).toThrow(/no 40-hex/);
  });
});
