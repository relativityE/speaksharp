// Merge-train pilot: HYPOTHETICAL approval records.
//
// The pilot cannot authenticate who wrote a record. Every agent and the PO share one GitHub identity,
// so no GitHub or Slack comment proves PO authorship. A record here is therefore labelled hypothetical,
// and only its binding is checked: repository, pull request, action scope and the exact patch fingerprint.
// A queue label is never an approval. A record never widens scope: it cannot authorise Edge, workflow,
// migration, permissions or settings changes (the planner holds those whatever the record says), and
// merge approval never includes deployment.
const REPO = /^[\w.-]+\/[\w.-]+$/;
const DIGEST = /^[0-9a-f]{64}$/;
export const APPROVAL_SCOPE_MERGE = 'merge';
const KEYS = new Set(['repository', 'pr', 'patchHash', 'scope']);

/** Parse untrusted input into records marked hypothetical. Invalid records are dropped, never repaired. */
export function parseHypotheticalApprovals(json) {
  let value;
  try {
    value = JSON.parse(json ?? '[]');
  } catch {
    return { records: [], rejected: ['approvals_not_json'] };
  }
  if (!Array.isArray(value)) return { records: [], rejected: ['approvals_not_array'] };
  const records = [];
  const rejected = [];
  value.forEach((raw, index) => {
    const ok = raw && typeof raw === 'object' && !Array.isArray(raw)
      && Object.keys(raw).every(key => KEYS.has(key))
      && REPO.test(raw.repository ?? '') && Number.isSafeInteger(raw.pr) && raw.pr > 0
      && DIGEST.test(raw.patchHash ?? '') && raw.scope === APPROVAL_SCOPE_MERGE;
    if (ok) records.push(Object.freeze({ ...raw, hypothetical: true }));
    else rejected.push(`approval_${index}_malformed`);
  });
  return { records, rejected };
}

/**
 * Bind a record to one candidate. Returns null when it binds; otherwise the hold reason.
 * @param {ReadonlyArray<object>} records
 */
export function approvalHold(records, { repository, pr, fingerprint }) {
  const mine = records.filter(r => r.repository === repository && r.pr === pr);
  if (mine.length === 0) return 'approval_missing';
  if (!mine.every(r => r.scope === APPROVAL_SCOPE_MERGE)) return 'approval_scope_not_merge';
  if (!fingerprint?.ok) return fingerprint?.reason ?? 'fingerprint_unavailable';
  // Only a record naming the CURRENT fingerprint binds. A record for an earlier patch does not carry:
  // a changed patch needs a new yes, which arrives as a new record.
  if (!mine.some(r => r.patchHash === fingerprint.hash)) return 'approval_patch_changed';
  return null;
}
