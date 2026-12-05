// Merge-train pilot: the PR's own change fingerprint.
//
// Reuses `patchHash` from review-carry-forward.mjs; this file does not reimplement it.
// The diff base is the VERIFIED merge base of main and the PR head, never the current main tip.
// So unrelated movement on main leaves a behind branch's fingerprint unchanged, and so does a clean
// catch-up merge of main. Any changed blob, file mode, added file or deleted file changes it.
import { spawnSync } from 'node:child_process';
import { patchHash } from '../review-carry-forward.mjs';

const SHA = /^[0-9a-f]{40}$/;

function git(cwd, args) {
  const result = spawnSync('git', ['--no-replace-objects', ...args], { cwd, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 });
  return { ok: !result.error && result.status === 0, out: result.stdout?.toString().trim() ?? '' };
}

/**
 * @returns {{ ok: true, mergeBase: string, hash: string } | { ok: false, reason: string }}
 */
export function prFingerprint(cwd, mainSha, headSha) {
  if (!SHA.test(mainSha ?? '') || !SHA.test(headSha ?? '')) return { ok: false, reason: 'fingerprint_invalid_ref' };
  const all = git(cwd, ['merge-base', '--all', mainSha, headSha]);
  const bases = all.ok ? all.out.split('\n').filter(Boolean) : [];
  // A criss-cross history has no single merge base, so the PR's own change is ambiguous.
  if (bases.length !== 1 || !SHA.test(bases[0])) return { ok: false, reason: 'fingerprint_merge_base_ambiguous' };
  const [mergeBase] = bases;
  if (!git(cwd, ['merge-base', '--is-ancestor', mergeBase, mainSha]).ok
    || !git(cwd, ['merge-base', '--is-ancestor', mergeBase, headSha]).ok) {
    return { ok: false, reason: 'fingerprint_merge_base_unverified' };
  }
  let hash;
  try {
    hash = patchHash(cwd, mergeBase, headSha);
  } catch {
    return { ok: false, reason: 'fingerprint_git_unavailable' };
  }
  if (!hash) return { ok: false, reason: 'fingerprint_empty_patch' };
  return { ok: true, mergeBase, hash };
}

/**
 * Every path the PR's own change touches, from the verified merge base, with rename detection OFF:
 * a rename is a deletion of the source plus an addition of the destination, so both sides are classified.
 * (GraphQL's changed-file list names only a rename's destination.)
 * @returns {{ ok: true, paths: string[] } | { ok: false, reason: string }}
 */
export function prChangedPaths(cwd, mergeBase, headSha) {
  if (!SHA.test(mergeBase ?? '') || !SHA.test(headSha ?? '')) return { ok: false, reason: 'changed_paths_invalid_ref' };
  const result = spawnSync('git', ['--no-replace-objects', 'diff', '--no-renames', '--no-ext-diff', '--name-only', '-z', mergeBase, headSha],
    { cwd, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0) return { ok: false, reason: 'changed_paths_git_unavailable' };
  return { ok: true, paths: result.stdout.toString().split('\0').filter(Boolean) };
}
