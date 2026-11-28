// Release-docs currency check (#1258 guard, PO 2026-11-28 "warn after 4, fail on 5th commit", option A).
//
// Runs ONCE in CI's `scope` job, after the `fetch-depth: 0` checkout, because it needs real history. The unit
// suite (tests/config/documentationContract.test.ts) keeps the content contradictions; it is re-executed by the
// evidence harness in a history-less copy, so it must not read Git.
//
// Fail-closed, never a weaker measure:
//   - the recorded baseline must be a real commit, an ancestor of HEAD and of the explicit `origin/main`;
//   - `origin/main` must resolve (a shallow checkout or renamed remote fails by name);
//   - distance is measured against the live mainline, NOT HEAD (a branch's own commits are not staleness) and NOT
//     merge-base (an old baseline's merge-base is itself, which scores 0 and passes silently).
// For a pull request the distance is the PROSPECTIVE squash: commits already on the live base plus the one this
// PR will add, so the 5th stale commit is blocked before it lands instead of leaving main red.
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const STALE_WARN_AFTER = 0;
export const STALE_WARNINGS_BEFORE_BLOCK = 4;

/** 0 behind is current; each commit behind is one warning; the 5th blocks. */
export function stalenessVerdict(distance) {
  if (!Number.isInteger(distance) || distance < 0) throw new Error(`invalid distance ${distance}`);
  const warnings = Math.max(0, distance - STALE_WARN_AFTER);
  const remaining = Math.max(0, STALE_WARNINGS_BEFORE_BLOCK - warnings);
  const verdict = warnings === 0 ? 'current' : warnings <= STALE_WARNINGS_BEFORE_BLOCK ? 'warn' : 'block';
  return { verdict, warnings, remaining };
}

/** The fixed-field CURRENCY-BLOCK baseline. Prose is deliberately not consulted. */
export function recordedBaseline(markdown) {
  const block = /<!-- CURRENCY-BLOCK\n([\s\S]*?)-->/.exec(markdown)?.[1];
  const line = block?.split('\n').map((l) => l.trim()).find((l) => l.startsWith('baseline:'));
  const sha = line?.slice('baseline:'.length).trim();
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('RELEASE_STATUS has no 40-hex CURRENCY-BLOCK baseline');
  return sha;
}

/**
 * @param {{ cwd: string, ref?: string }} input `ref` is GITHUB_REF. Only a checkout that IS main (`refs/heads/main`:
 *   a push, schedule or dispatch on main) is judged as-is. Anything else (a pull request, a merge queue, a manual
 *   full-lane dispatch on a PR branch, or an unknown ref) is judged as the prospective squash (+1), because that is
 *   the commit it would add (review of #2000 at bddc7cbd: a PR-branch dispatch must not qualify the 5th stale commit).
 */
export function measureCurrency({ cwd, ref }) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const baseline = recordedBaseline(readFileSync(path.join(cwd, 'product_release/RELEASE_STATUS.md'), 'utf8'));
  try { git('cat-file', '-e', `${baseline}^{commit}`); }
  catch { throw new Error(`recorded baseline ${baseline} is not a commit in this repository`); }
  let mainline;
  try { mainline = git('rev-parse', '--verify', 'origin/main^{commit}'); }
  catch { throw new Error('cannot resolve origin/main, so staleness is UNMEASURED; this check does not fall back to a weaker comparison'); }
  for (const [tip, name] of [['HEAD', 'this checkout'], [mainline, 'origin/main']]) {
    try { git('merge-base', '--is-ancestor', baseline, tip); }
    catch { throw new Error(`recorded baseline ${baseline} is not an ancestor of ${name}`); }
  }
  const behind = Number(git('rev-list', '--count', `${baseline}..${mainline}`));
  if (!Number.isInteger(behind)) throw new Error('unreadable distance');
  const prospective = ref !== 'refs/heads/main';
  const distance = behind + (prospective ? 1 : 0);
  return { baseline, mainline, behind, prospective, distance, ...stalenessVerdict(distance) };
}

export function report(result) {
  const where = result.prospective ? 'once this change lands on origin/main' : 'behind origin/main';
  const counted = `${result.distance} commit${result.distance === 1 ? '' : 's'} ${where}`;
  if (result.verdict === 'block') {
    return { exitCode: 1, line: `::error title=Stale release docs::RELEASE_STATUS/ROADMAP baseline is ${counted}, `
      + `past ${STALE_WARNINGS_BEFORE_BLOCK} warnings. Refresh the release docs first.` };
  }
  if (result.verdict === 'warn') {
    return { exitCode: 0, line: `::warning title=Stale release docs::RELEASE_STATUS/ROADMAP baseline is ${counted} `
      + `(warning ${result.warnings} of ${STALE_WARNINGS_BEFORE_BLOCK}; ${result.remaining} left before this blocks CI). Refresh the release docs.` };
  }
  return { exitCode: 0, line: `Release docs current: baseline ${result.baseline.slice(0, 8)} is origin/main.` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = measureCurrency({ cwd: process.cwd(), ref: process.env.GITHUB_REF });
    const { exitCode, line } = report(result);
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line.replace(/^::\w+ title=[^:]+::/, '')}\n`);
    process.exitCode = exitCode;
  } catch (error) {
    console.log(`::error title=Release docs currency unmeasured::${error.message}`);
    process.exitCode = 1;
  }
}
