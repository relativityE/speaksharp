"use strict";
/**
 * The bound recovery of ONE nightly leg: the reviewed target, and the record prior-cleanup-gate.cjs reads as
 * `recovery/<key>/<leg>.json` to clear a leg whose cleanup was never proven.
 *
 * The target is a reviewed constant, not a dispatch input (Sam, 12-13: "pin the exact run/attempt/leg/source/served tuple;
 * no dispatch selectors"). It names the one leg of the one run whose run-owned account a recovery may remove: J7.a of the
 * 12-12 shakeout, which launched and was ended by the launcher's deadline with cleanup not run. A later recovery changes
 * this constant in a reviewed commit. Which account of that leg is NOT here: the route is bound to the one account the
 * owner audited by legAccountDigest(), whose pinned value is a protected input ("match the already-audited account
 * identity using a protected binding, not just a unique address pattern and run binding").
 *
 * A record exists only for a recovery that FOUND exactly one account, deleted it and proved the same identity gone. An
 * empty first lookup, an incomplete listing or an incomplete readback builds nothing: the leg stays unproven.
 * Pure builder; the writer mirrors nightly-cleanup-record.cjs and is wired to no workflow here.
 */
const { createHash } = require('node:crypto');
const { occurrenceKey } = require('./occurrence-key.cjs');

const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN = /^[1-9]\d{0,15}$/;
const REPO = 'relativityE/speaksharp';

// Sam, 12-16: J7.c of manual occurrence 2026-12-16-run-49809044924 ended run-owned-cleanup-not-proven, and the bound read-only
// inventory (rc-gates 49838220220 on fac300cf) found exactly one account of that run, labelled adverse-offline-mid-download.
// A manual target is read and bound only under its own run key, never a date key. The Dec 12 J7.a target it replaces is
// frozen in tests/historical-dec12-leg-recovery-target.cjs; its recovery record on the state ref is untouched.
const NIGHTLY_LEG_RECOVERY_TARGET = Object.freeze({
    slot: '2026-12-16T03:00:00Z',
    runId: '49809044924',
    attempt: 1,
    leg: 'J7.c',
    sourceSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0',
    servedSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0',
    /** The label the leg's journey gives its one disposable account (rwtAdverseJourney.ts: `adverse-${variant}`). */
    accountLabel: 'adverse-offline-mid-download',
    manual: true,
});

const J1E_RECOVERY_TARGET = Object.freeze({
    slot: '2026-12-19T03:00:00Z', runId: '50509789181', attempt: 1, leg: 'J1.e',
    sourceSha: '98c9b9b445161b0cda58b941b005316c763054f2',
    servedSha: 'f5512d53b45feba10e74b6f8bff158c26719cafe',
    accountLabel: 'trial-crossing', manual: true,
});
const J1E_RECOVERY_SPEC = 'tests/live/nightly-j1e-recovery.live.spec.ts';

// Run 51804393186 (full run on 21ee29d3): the J1 coaching job (J1.a, then J1.b on the same account) ended with its run-owned
// cleanup unverified. The account's last take was still active, anchored to its lease, with an admitted save obligation, so the
// ordinary guarded delete was refused. This target is removed only through the single-target leg route, which closes that one
// take as a synthetic discard (never a save) inside the existing recovery cleanup and then deletes as usual. One account
// carries both legs, so one cleared recovery writes a record for each of them.
const J1AB_RECOVERY_TARGET = Object.freeze({
    slot: '2026-12-25T03:00:00Z', runId: '51804393186', attempt: 1, leg: 'J1.a',
    sourceSha: '21ee29d367cdcf2afce61e55fd73b4e5fd14e13c',
    servedSha: '21ee29d367cdcf2afce61e55fd73b4e5fd14e13c',
    /** rwtJourney.ts newDisposableEmail: the coaching journey's account is `rwt-journey-open-mic-<ms>-<run>@<domain>`. */
    accountLabel: 'open-mic', manual: true,
    /** The one stopped take of the ended run is closed as a synthetic discard before the guarded delete. */
    stoppedTake: 'synthetic-discard',
    /** The stopped take's expiry as the audit read it (to the microsecond, UTC). Only that exact, unextended expiry is discarded. */
    auditedExpiresAt: '2026-12-25T15:22:55.363970Z',
    /** The take's recording fence as the audit read it (set by the original run before its one cleanup claim). Never unfenced. */
    auditedFencedAt: '2026-12-25T15:18:28.010697Z', auditedFenceReason: 'displaced',
    legs: Object.freeze(['J1.a', 'J1.b']),
});
const J1AB_RECOVERY_SPEC = 'tests/live/nightly-j1-recovery.live.spec.ts';

/** The one state-ref key the target may be bound under: a manual target's own run key, a scheduled target's date key. */
const targetKey = (target = NIGHTLY_LEG_RECOVERY_TARGET) =>
    occurrenceKey({ slot: target?.slot, runId: target?.runId, manual: target?.manual === true });

/**
 * The protected binding to the ONE account the owner audited for this leg: SHA-256 over a fixed label, the run, attempt
 * and leg, and the account id. The pinned value is never in source, logs or artifacts: the owner supplies it as a
 * protected input at the execution step, and the route compares it with this digest of the one candidate's id.
 * Null for anything that is not a UUID. The same id under another run or leg gives another digest.
 */
function legAccountDigest(accountId, target = NIGHTLY_LEG_RECOVERY_TARGET) {
    if (typeof accountId !== 'string' || !UUID.test(accountId.toLowerCase())) return null;
    return createHash('sha256')
        .update(`speaksharp-nightly-leg-account/v1\n${target.runId}\n${target.attempt}\n${target.leg}\n${accountId.toLowerCase()}`, 'utf8')
        .digest('hex');
}

/** The slot claim on the state ref is exactly the pinned occurrence: same run, attempt, source and served release. */
function claimIsTarget(claim, target = NIGHTLY_LEG_RECOVERY_TARGET) {
    return claim !== null && typeof claim === 'object' && !Array.isArray(claim) &&
        claim.schema === 'speaksharp-nightly-claim/v1' && claim.slot === target.slot && claim.runId === target.runId &&
        claim.attempt === target.attempt && claim.sourceSha === target.sourceSha && claim.servedSha === target.servedSha;
}

/**
 * `report` is the recovery's own content-free result (rwtNightlyLegRecovery.ts); `recovery` is the run that produced it.
 * Null unless the claim is the target, the report is for that exact run, attempt and leg, and it proves one account
 * found, that one deleted and none remaining.
 */
function buildRecoveryRecord({ claim, report, recovery, target = NIGHTLY_LEG_RECOVERY_TARGET } = {}) {
    if (!claimIsTarget(claim, target)) return null;
    if (report === null || typeof report !== 'object' || report.mode !== 'delete' || report.status !== 'CLEARED' || report.found !== 1 ||
        report.deleted !== 1 || report.remaining !== 0 || report.runId !== target.runId ||
        report.attempt !== target.attempt || report.leg !== target.leg) return null;
    if (!RUN.test(recovery?.runId ?? '') || recovery.runId === target.runId || recovery.attempt !== 1 ||
        !SHA.test(recovery.sha ?? '')) return null;
    return { schema: 'speaksharp-nightly-recovery/v1', slot: claim.slot, runId: claim.runId, attempt: claim.attempt,
        sourceSha: claim.sourceSha, servedSha: claim.servedSha, leg: target.leg, outcome: 'cleared',
        evidence: { found: 1, deleted: 1, remaining: 0 },
        recovery: { runId: recovery.runId, attempt: 1, sha: recovery.sha } };
}

/**
 * The J1.a and J1.b records of the one J1 recovery: both or neither. The report is the route's own CLEARED report for J1.a;
 * J1.b's record is the same proof for the same account under J1.b's leg.
 */
function buildJ1abRecoveryRecords({ claim, report, recovery } = {}) {
    const t = J1AB_RECOVERY_TARGET;
    if (report === null || typeof report !== 'object' || report.leg !== t.leg) return null;
    const records = t.legs.map((leg) => buildRecoveryRecord({ claim, report: { ...report, leg }, recovery, target: { ...t, leg } }));
    return records.every((r) => r !== null) ? records : null;
}

const GIT = `/repos/${REPO}/git`;

// #2225: used by the converge writer (nightly-recovery-converge.cjs) only. This file's single-record writer keeps its original
// once-only semantics (Sam, #2225 review 2): an existing recovery file always refuses here.
/** A stored recovery record clears exactly this claim's leg: the same fields the prior-cleanup gate requires, plus 1/1/0. */
function clearsLeg(stored, claim, target) {
    return stored !== null && typeof stored === 'object' && !Array.isArray(stored) && stored.schema === 'speaksharp-nightly-recovery/v1' &&
        stored.slot === claim.slot && stored.runId === claim.runId && stored.attempt === claim.attempt &&
        stored.sourceSha === claim.sourceSha && stored.servedSha === claim.servedSha && stored.leg === target.leg &&
        stored.outcome === 'cleared' && stored.evidence?.found === 1 && stored.evidence?.deleted === 1 && stored.evidence?.remaining === 0 &&
        // The writer's own provenance is kept as stored (an earlier dispatch may have written it), but it must be well formed.
        RUN.test(stored.recovery?.runId ?? '') && stored.recovery.runId !== claim.runId && stored.recovery.attempt === 1 &&
        SHA.test(stored.recovery.sha ?? '');
}

async function readJsonBlob(api, item) {
    if (item?.type !== 'blob' || !SHA.test(item.sha ?? '')) return null;
    const blob = await api('GET', `${GIT}/blobs/${item.sha}`);
    if (blob?.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') return null;
    return JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8'));
}
const STATE_REF = 'refs/heads/nightly-regression-state';

/**
 * Writes the record once on the nightly state ref, beside the claim it clears. Same rules as the cleanup record: the
 * claim file must already be there and match exactly (it is read, never rewritten), the recovery file must not exist, one
 * non-forced fast-forward commit, and a readback. Any doubt before the ref update refuses; any doubt after it is
 * 'unconfirmed', never retried or overwritten.
 */
async function writeRecoveryRecord({ claim, record, api, target = NIGHTLY_LEG_RECOVERY_TARGET } = {}) {
    const no = (reason) => ({ written: false, reason });
    if (typeof api !== 'function' || !claimIsTarget(claim, target) || record?.schema !== 'speaksharp-nightly-recovery/v1' ||
        record.slot !== claim.slot || record.runId !== claim.runId || record.attempt !== claim.attempt ||
        record.sourceSha !== claim.sourceSha || record.servedSha !== claim.servedSha || record.leg !== target.leg ||
        record.outcome !== 'cleared') return no('nightly-recovery-record-unbound');
    let refUpdateSent = false;
    const unconfirmed = { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' };
    try {
        const before = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        const old = before?.object?.sha;
        if (before?.ref !== STATE_REF || before.object?.type !== 'commit' || !SHA.test(old ?? ''))
            return no('nightly-state-ref-unverified');
        const parent = await api('GET', `${GIT}/commits/${old}`);
        const oldTree = parent?.tree?.sha;
        if (parent?.sha !== old || !SHA.test(oldTree ?? '')) return no('nightly-state-head-mismatch');
        const listed = await api('GET', `${GIT}/trees/${oldTree}?recursive=1`);
        if (listed?.sha !== oldTree || listed.truncated !== false || !Array.isArray(listed.tree))
            return no('nightly-state-tree-unverified');
        // Only the target's own key: a manual target never falls back to the date key (a scheduled night's claim), and a
        // scheduled target never binds a run key.
        const key = targetKey(target);
        if (key === null) return no('nightly-recovery-claim-key-invalid');
        const file = `recovery/${key}/${target.leg}.json`;
        if (listed.tree.some(item => item.path === file)) return no('nightly-recovery-record-already-written');
        const claimItem = listed.tree.find(item => item.path === `occurrence/${key}.json` && item.type === 'blob');
        if (!SHA.test(claimItem?.sha ?? '')) return no('nightly-recovery-claim-missing');
        const blob = await api('GET', `${GIT}/blobs/${claimItem.sha}`);
        const stored = blob?.encoding === 'base64' && typeof blob.content === 'string'
            ? JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) : null;
        if (blob?.sha !== claimItem.sha || JSON.stringify(stored) !== JSON.stringify(claim))
            return no('nightly-recovery-claim-mismatch');
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: [
            { path: file, mode: '100644', type: 'blob', content: `${JSON.stringify(record)}\n` },
        ] });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly recovery ${claim.slot} ${target.leg}`,
            tree: tree.sha, parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        const back = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        if (back?.ref !== STATE_REF || back.object?.sha !== commit.sha) return unconfirmed;
        return { written: true, stateCommit: commit.sha };
    } catch {
        return refUpdateSent ? unconfirmed : no('nightly-recovery-record-not-confirmed');
    }
}

module.exports = { NIGHTLY_LEG_RECOVERY_TARGET, J1E_RECOVERY_TARGET, J1E_RECOVERY_SPEC, J1AB_RECOVERY_TARGET, J1AB_RECOVERY_SPEC, buildJ1abRecoveryRecords, targetKey, claimIsTarget, legAccountDigest, buildRecoveryRecord, writeRecoveryRecord, clearsLeg, readJsonBlob };
