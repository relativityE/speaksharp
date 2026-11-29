// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { measureCurrency, recordedBaseline, report, stalenessVerdict } from '../../scripts/check-docs-currency.mjs';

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
    expect(report(measure(r.dir)).exitCode).toBe(1);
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
    expect(report(measure(r.dir, 'refs/pull/7/merge')).line).toMatch(/^::warning title=Stale release docs::.*1 commit once this change lands.*warning 1 of 4; 3 left/);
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

  it('reads only the fixed-field block, and refuses a missing or malformed baseline', () => {
    expect(recordedBaseline(`<!-- CURRENCY-BLOCK\nbaseline: ${'a'.repeat(40)}\n-->`)).toBe('a'.repeat(40));
    expect(() => recordedBaseline('baseline: ' + 'a'.repeat(40))).toThrow(/no 40-hex/);
    expect(() => recordedBaseline('<!-- CURRENCY-BLOCK\nbaseline: abc123\n-->')).toThrow(/no 40-hex/);
  });
});
