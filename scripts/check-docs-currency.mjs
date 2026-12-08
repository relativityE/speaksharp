// Release-docs currency check (#1258 guard, PO 2026-11-28 "warn after 4, fail on 5th commit", option A; moved to
// release time by the PO's 2026-12-04 adoption of P8).
//
// Two explicit modes, and no default:
//   --mode=pr       CI's `scope` job. Staleness only WARNS, however far behind: a stale baseline says the next
//                   frontend or Edge release will block, but it never stops a pull request or a push to main.
//   --mode=release  production-release.yml, before frontend or Edge publishing, on the exact authorized SHA
//                   (EXPECTED_HEAD_SHA). 1-4 behind warn; the 5th blocks the release.
// Emergency (Sam, 2026-12-04): an Edge-only staleness override, default off (DOCS_AGE_WAIVER, from the release
// workflow's optional `emergency_docs_waiver` input). It must read exactly
//   WAIVE DOCS AGE FOR edge-functions AT <the authorized SHA>: <incident reference or reason>
// and waives ONLY the age threshold; it is recorded in the run summary. A frontend (or any other) release with a
// waiver is refused, not silently ignored. Frontend rollback is a Vercel action and never reaches this check.
// Integrity errors fail in BOTH modes, waiver or not: a missing or malformed baseline, a baseline that is not a commit or not an
// ancestor, or an unresolvable origin/main is never downgraded to a warning. (Only the approved squash below carries a
// baseline that is missing or not an ancestor, and only by re-proving it on local Git.)
//
// Needs real history (a `fetch-depth: 0` checkout). The unit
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
//
// Owner-approved history squash (#1920 receipt as the design start, Sam 2026-12-07): when the recorded baseline is
// not an ancestor ONLY because an owner-approved, verified identical-tree squash replaced the history that held it,
// the baseline is carried across that one squash instead of stranding release CI. The authority comes from
// scripts/lib/docsCurrencySquashAuthority.mjs (the trusted #1920 verifier on the forced push itself; afterwards, the
// owner's exact approval line plus that push's green verified-squash audit). Every structural fact is then re-proved on
// local Git by verifySquashCarry below. Nothing is weakened: the staleness counts every original commit the baseline
// missed, and an unrelated or forged baseline, a changed tree, a wrong squash parent or an unapproved rewrite still fails.
import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const STALE_WARN_AFTER = 0;

/** The recorded baseline is not an ancestor; the CLI may look for an approved squash that carried it, nothing else. */
export class BaselineNotAncestorError extends Error {
  constructor(message, baseline) { super(message); this.baseline = baseline; }
}

/**
 * The recorded baseline is not in this checkout at all. A clean clone of a squashed main lacks the displaced history, so
 * this too may look for an approved squash; the authority then fetches that squash's exact displaced main, and the
 * baseline must arrive with it and sit inside the squashed range. Otherwise the original error stands.
 */
export class BaselineMissingError extends BaselineNotAncestorError {}

const FULL_SHA = /^(?!0{40}$)[0-9a-f]{40}$/;

/**
 * Re-prove on local Git that `squash` (an authority's claim: { before, after, parent, tree, source }) is exactly the one
 * owner-approved identical-tree squash that displaced `baseline`. Throws on any mismatch; never returns a weaker answer.
 * @returns {{ before: string, after: string, squashedAfterBaseline: number, source: string }}
 */
export function verifySquashCarry({ git, baseline, squash, tips }) {
  const { before, after, parent, tree, source } = squash ?? {};
  if (![before, after, parent, tree].every((v) => typeof v === 'string' && FULL_SHA.test(v))
      || new Set([before, after, parent]).size !== 3 || typeof source !== 'string' || !source) {
    throw new Error('the history-squash authority returned an incomplete identity');
  }
  const has = (sha) => { try { git('cat-file', '-e', `${sha}^{commit}`); return true; } catch { return false; } };
  const ancestor = (a, b) => { try { git('merge-base', '--is-ancestor', a, b); return true; } catch { return false; } };
  if (!has(before) || !has(after) || !has(parent)) throw new Error(`the approved squash ${after} or its displaced main ${before} is not available locally`);
  if (git('rev-parse', `${before}^{tree}`) !== tree || git('rev-parse', `${after}^{tree}`) !== tree) {
    throw new Error(`the history rewrite ${before} -> ${after} changed the tree, so the baseline is not carried`);
  }
  if (git('rev-list', '--parents', '-n', '1', after) !== `${after} ${parent}`) {
    throw new Error(`the approved squash ${after} does not have the single approved parent ${parent}`);
  }
  for (const [tip, name] of tips) {
    if (!ancestor(after, tip)) throw new Error(`the approved squash ${after} is not an ancestor of ${name}`);
  }
  // The baseline must sit strictly inside the squashed range: after the squash parent, at or before the displaced main.
  if (baseline === parent || !ancestor(parent, baseline) || !ancestor(baseline, before)) {
    throw new Error(`recorded baseline ${baseline} is not inside the approved squash ${parent}..${before}`);
  }
  const squashedAfterBaseline = Number(git('rev-list', '--count', `${baseline}..${before}`));
  if (!Number.isInteger(squashedAfterBaseline) || squashedAfterBaseline < 0) throw new Error('unreadable distance');
  return { before, after, squashedAfterBaseline, source };
}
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
export const MODES = Object.freeze(['pr', 'release']);
export const WAIVER_FORM = 'WAIVE DOCS AGE FOR edge-functions AT <exact SHA>: <incident reference or reason, 10-200 chars>';

/**
 * The Edge-only emergency docs-age waiver, or null when none was supplied. Throws on any waiver that is not exactly
 * the Edge form for the exact authorized SHA with a single-line reason (no newline can reach a workflow command).
 * @param {{ waiver?: string, operation?: string, expectedSha?: string }} input
 */
export function emergencyWaiver({ waiver, operation, expectedSha }) {
  if (waiver === undefined || waiver === '') return null;
  if (operation !== 'edge-functions') throw new Error(`the emergency docs-age waiver is for only an edge-functions release, not ${operation}`);
  const match = /^WAIVE DOCS AGE FOR edge-functions AT ([0-9a-f]{40}): ([A-Za-z0-9 #._,:()/-]{10,200})$/.exec(waiver);
  if (!match || match[1] !== expectedSha) throw new Error(`the emergency docs-age waiver must read exactly: ${WAIVER_FORM}`);
  return { sha: match[1], reason: match[2] };
}

/**
 * @param {{ cwd: string, ref?: string, mode?: 'pr' | 'release', expectedSha?: string,
 *   squash?: { before: string, after: string, parent: string, tree: string, source: string } }} input In release mode the
 *   checkout must BE `expectedSha` (the authorized release SHA), and the distance is the commits that SHA ships past the
 *   baseline; a release is never a prospective squash. `squash` is an approved-squash authority's claim; it is used only
 *   when the baseline is missing or not an ancestor, and only after verifySquashCarry re-proves it on local Git.
 */
export function measureCurrency({ cwd, ref, mode = 'pr', expectedSha, squash }) {
  if (!MODES.includes(mode)) throw new Error(`mode must be pr or release, not ${mode}`);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (mode === 'release') {
    if (!/^[0-9a-f]{40}$/.test(expectedSha ?? '')) throw new Error('release mode needs the exact 40-hex authorized release SHA');
    const head = git('rev-parse', 'HEAD');
    if (head !== expectedSha) throw new Error(`checkout ${head} is not the authorized release SHA ${expectedSha}`);
  }
  const baseline = recordedBaseline(readFileSync(path.join(cwd, 'product_release/RELEASE_STATUS.md'), 'utf8'));
  try { git('cat-file', '-e', `${baseline}^{commit}`); }
  catch {
    const message = `recorded baseline ${baseline} is not a commit in this repository`;
    // With a claim in hand the displaced main has already been fetched: still missing means not inside that squash.
    if (squash) throw new Error(`${message}, even with the approved squash's displaced main fetched`);
    throw new BaselineMissingError(message, baseline);
  }
  let mainline;
  try { mainline = git('rev-parse', '--verify', 'origin/main^{commit}'); }
  catch { throw new Error('cannot resolve origin/main, so staleness is UNMEASURED; this check does not fall back to a weaker comparison'); }
  const tips = [['HEAD', 'this checkout'], [mainline, 'origin/main']];
  const missing = tips.filter(([tip]) => { try { git('merge-base', '--is-ancestor', baseline, tip); return false; } catch { return true; } });
  let carried = null;
  if (missing.length) {
    if (!squash) throw new BaselineNotAncestorError(`recorded baseline ${baseline} is not an ancestor of ${missing[0][1]}`, baseline);
    carried = verifySquashCarry({ git, baseline, squash, tips });
  }
  const shipped = mode === 'release' ? 'HEAD' : mainline;
  // Across a carried squash, every original commit the baseline missed still counts: the squashed ones after the
  // baseline, plus everything that has landed on top of the squash.
  const behind = carried
    ? carried.squashedAfterBaseline + Number(git('rev-list', '--count', `${carried.after}..${shipped}`))
    : Number(git('rev-list', '--count', `${baseline}..${shipped}`));
  if (!Number.isInteger(behind)) throw new Error('unreadable distance');
  const prospective = mode === 'pr' && ref !== 'refs/heads/main';
  const distance = behind + (prospective ? 1 : 0);
  return { baseline, mainline, behind, prospective, distance, ...(carried ? { carried } : {}), ...stalenessVerdict(distance) };
}

/**
 * measureCurrency, and only when the baseline is missing from this checkout or not an ancestor, one more try with the
 * claim `resolve({ baseline })` returns (the CLI's resolver is resolveSquashClaim). No claim, a refused claim or a claim
 * that does not carry the baseline keeps the original error; nothing else is retried.
 * @param {Parameters<typeof measureCurrency>[0]} input
 * @param {(args: { baseline: string }) => Promise<object | null>} resolve
 */
export async function measureWithSquashAuthority(input, resolve) {
  try { return measureCurrency(input); }
  catch (error) {
    if (!(error instanceof BaselineNotAncestorError)) throw error;
    let squash;
    try { squash = await resolve({ baseline: error.baseline }); }
    catch (authority) { throw new Error(`${error.message}, and no approved squash carries it: ${authority.message}`); }
    if (!squash) throw error;
    try { return measureCurrency({ ...input, squash }); }
    catch (carry) { throw new Error(`${error.message}, and the approved squash does not carry it: ${carry.message}`); }
  }
}

/**
 * @param {'pr' | 'release'} mode Staleness blocks only in release mode; pr mode warns ahead of the release.
 * @param {{ sha: string, reason: string } | null} [waiver] From emergencyWaiver(); release mode only.
 */
export function report(result, mode, waiver = null) {
  if (!MODES.includes(mode)) throw new Error(`mode must be pr or release, not ${mode}`);
  if (waiver && mode !== 'release') throw new Error('the emergency docs-age waiver applies in release mode only');
  const where = result.prospective ? 'once this change lands on origin/main'
    : mode === 'release' ? 'behind this release SHA' : 'behind origin/main';
  const counted = `${result.distance} commit${result.distance === 1 ? '' : 's'} ${where}`;
  if (result.verdict === 'block' && mode === 'pr') {
    return { exitCode: 0, line: `::warning title=Stale release docs::RELEASE_STATUS/ROADMAP baseline is ${counted}, `
      + `past ${STALE_WARNINGS_BEFORE_BLOCK} warnings. This does not block CI, but it will block the next frontend or Edge release. `
      + 'Refresh the release docs before releasing.' };
  }
  if (result.verdict === 'block' && waiver) {
    return { exitCode: 0, line: `::warning title=Stale release docs WAIVED::RELEASE_STATUS/ROADMAP baseline is ${counted}, `
      + `past ${STALE_WARNINGS_BEFORE_BLOCK} warnings. Emergency Edge release at ${waiver.sha} proceeds under the docs-age waiver: `
      + `${waiver.reason}. Refresh the release docs next.` };
  }
  if (result.verdict === 'block') {
    return { exitCode: 1, line: `::error title=Stale release docs::RELEASE_STATUS/ROADMAP baseline is ${counted}, `
      + `past ${STALE_WARNINGS_BEFORE_BLOCK} warnings. Refresh the release docs before this release.` };
  }
  if (result.verdict === 'warn') {
    return { exitCode: 0, line: `::warning title=Stale release docs::RELEASE_STATUS/ROADMAP baseline is ${counted} `
      + `(warning ${result.warnings} of ${STALE_WARNINGS_BEFORE_BLOCK}; ${result.remaining} left before this blocks a frontend or Edge release). Refresh the release docs.` };
  }
  return { exitCode: 0, line: `Release docs current: baseline ${result.baseline.slice(0, 8)} is origin/main.` };
}

/** The report, plus one notice naming the approved squash that carried the baseline, when one did. */
export function reportLines(result, mode, waiver = null) {
  const { exitCode, line } = report(result, mode, waiver);
  const lines = [line];
  if (result.carried) {
    lines.push(`::notice title=Release docs baseline carried across an approved squash::${result.baseline.slice(0, 8)} was displaced `
      + `by the owner-approved identical-tree squash ${result.carried.before.slice(0, 8)} -> ${result.carried.after.slice(0, 8)} `
      + `(${result.carried.source}); its ${result.carried.squashedAfterBaseline} squashed commit(s) after the baseline still count.`);
  }
  return { exitCode, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const flag = process.argv.slice(2).find((a) => a.startsWith('--mode='));
    const mode = flag?.slice('--mode='.length);
    if (!MODES.includes(mode)) throw new Error('--mode=pr or --mode=release is required');
    const expectedSha = process.env.EXPECTED_HEAD_SHA;
    const waiver = mode === 'release'
      ? emergencyWaiver({ waiver: process.env.DOCS_AGE_WAIVER, operation: process.env.OPERATION, expectedSha }) : null;
    const input = { cwd: process.cwd(), ref: process.env.GITHUB_REF, mode, expectedSha };
    const result = await measureWithSquashAuthority(input, async ({ baseline }) => {
      const { resolveSquashClaim } = await import('./lib/docsCurrencySquashAuthority.mjs');
      return resolveSquashClaim({ root: process.cwd(), baseline, env: process.env });
    });
    const { exitCode, lines } = reportLines(result, mode, waiver);
    for (const line of lines) {
      console.log(line);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line.replace(/^::\w+ title=[^:]+::/, '')}\n`);
    }
    process.exitCode = exitCode;
  } catch (error) {
    console.log(`::error title=Release docs currency unmeasured::${error.message}`);
    process.exitCode = 1;
  }
}
