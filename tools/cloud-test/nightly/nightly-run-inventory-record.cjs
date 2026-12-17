"use strict";
/**
 * The run-wide inventory record for ONE pinned nightly occurrence (PO, 12-15): instead of reconstructing what each of the
 * 23 legs did on 12-12 (the job metadata that would prove it is unavailable), prove that NOTHING from that run remains on
 * production today. prior-cleanup-gate.cjs reads it as `recovery/<date>/run.json` and only when `cleanup/<date>.json` is
 * missing; it is its own outcome ("verified present-state zero"), never a `complete` or `no-effects` leg state.
 *
 * The target is a reviewed constant, not a dispatch input (review, 12-13: no dispatch selectors). A record exists only for an
 * inventory that READ every source completely and counted zero in each: accounts carrying the run's mark (address or
 * server-written binding), feedback fences and save-journal claims bound to the run, trial rows under the run's address and
 * spend rows under its run id, with no surface left unreadable. Any unreadable source or surface, any residue, or a report
 * for another run builds nothing. Unknown is never zero.
 */
const { PRESERVED_UNATTRIBUTED_PIN, preservedPinMatchesTarget, preservedPinState } = require('./preserved-unattributed-feedback.cjs');
const { claimKeyIn, occurrenceKey } = require('./occurrence-key.cjs');
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const REPO = 'relativityE/speaksharp';
const SCHEMA = 'speaksharp-nightly-run-inventory/v1';
const SOURCES = Object.freeze(['accounts', 'fences', 'journal', 'trial', 'spend', 'feedback']);

// Sam, 12-16: manual occurrence 2026-12-16-run-49809044924 (J7.c ended run-owned-cleanup-unverified and the protected writer
// recorded no cleanup). A manual target is read and bound only under its own run key, never a date key.
const NIGHTLY_RUN_INVENTORY_TARGET = Object.freeze({
    slot: '2026-12-16T03:00:00Z',
    runId: '49809044924',
    attempt: 1,
    sourceSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0',
    servedSha: '1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0',
    manual: true,
});

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The slot claim on the state ref is exactly the pinned occurrence: same run, attempt, source and served release. */
function claimIsInventoryTarget(claim, target = NIGHTLY_RUN_INVENTORY_TARGET) {
    return plain(claim) && claim.schema === 'speaksharp-nightly-claim/v1' && claim.slot === target.slot &&
        claim.runId === target.runId && claim.attempt === target.attempt && claim.sourceSha === target.sourceSha &&
        claim.servedSha === target.servedSha;
}

/** The one state-ref key the target may be bound under: a manual target's own run key, a scheduled target's date key. */
const targetKey = (target) => occurrenceKey({ slot: target?.slot, runId: target?.runId, manual: target?.manual === true });

const readZero = (s) => plain(s) && s.state === 'read' && s.count === 0;

/**
 * `report` is the inventory's own content-free result (rwtNightlyRunInventory.ts); `inventory` is the run that produced it.
 * Null unless the claim is the target, the report is for that exact run and attempt, and every source was read with count 0.
 */
function buildRunInventoryRecord({ claim, report, inventory, target = NIGHTLY_RUN_INVENTORY_TARGET } = {}) {
    if (!claimIsInventoryTarget(claim, target)) return null;
    if (!plain(report) || report.status !== 'CLEARED' || report.runId !== target.runId || report.attempt !== target.attempt ||
        !plain(report.sources) || Object.keys(report.sources).sort().join() !== [...SOURCES].sort().join() ||
        !SOURCES.every(k => readZero(report.sources[k])) || !Array.isArray(report.unreadableSurfaces) ||
        report.unreadableSurfaces.length !== 0) return null;
    if (!RUN.test(inventory?.runId ?? '') || inventory.runId === target.runId || inventory.attempt !== 1 ||
        !SHA.test(inventory.sha ?? '')) return null;
    return { schema: SCHEMA, slot: claim.slot, runId: claim.runId, attempt: claim.attempt, sourceSha: claim.sourceSha,
        servedSha: claim.servedSha, outcome: 'cleared', evidence: { accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0, feedback: 0 },
        inventory: { runId: inventory.runId, attempt: 1, sha: inventory.sha } };
}

/**
 * The pinned run's PRESERVED record (Sam, 12-16): every source but feedback read 0 and feedback is exactly the pinned preserved
 * set (preserved-unattributed-feedback.cjs, active and for this target). Its outcome is `preserved_unattributed` with the
 * pinned count and digest, never 0: `runInventoryClears` below accepts only `cleared`, so this record never clears by itself.
 */
function buildPreservedInventoryRecord({ claim, report, inventory, target = NIGHTLY_RUN_INVENTORY_TARGET,
    pin = PRESERVED_UNATTRIBUTED_PIN } = {}) {
    if (!claimIsInventoryTarget(claim, target)) return null;
    if (preservedPinState(pin) !== 'active' || !preservedPinMatchesTarget(pin, target)) return null;
    // Reject a report without a plain `sources` object before reading it (review 12-16): refused, never thrown.
    if (!plain(report) || !plain(report.sources)) return null;
    const others = SOURCES.filter(k => k !== 'feedback');
    const fb = report.sources.feedback;
    if (report.status !== 'PRESERVED_UNATTRIBUTED' || report.runId !== target.runId || report.attempt !== target.attempt ||
        Object.keys(report.sources).sort().join() !== [...SOURCES].sort().join() || !others.every(k => readZero(report.sources[k])) ||
        !plain(fb) || fb.state !== 'preserved' || fb.unresolved !== pin.count || fb.digest !== pin.digest ||
        !Array.isArray(report.unreadableSurfaces) || report.unreadableSurfaces.length !== 0) return null;
    if (!RUN.test(inventory?.runId ?? '') || inventory.runId === target.runId || inventory.attempt !== 1 ||
        !SHA.test(inventory.sha ?? '')) return null;
    return { schema: SCHEMA, slot: claim.slot, runId: claim.runId, attempt: claim.attempt, sourceSha: claim.sourceSha,
        servedSha: claim.servedSha, outcome: 'preserved_unattributed',
        evidence: { accounts: 0, fences: 0, journal: 0, trial: 0, spend: 0, feedback: { preserved: pin.count, digest: pin.digest } },
        inventory: { runId: inventory.runId, attempt: 1, sha: inventory.sha } };
}

/**
 * The gate's check: a parsed `recovery/<date>/run.json` clears the occurrence only when the claim IS the pinned target (no
 * generic missing-record bypass for any other night, review 12-15) and the record is exactly a cleared, bound, all-zero record.
 */
function runInventoryClears(record, claim, date, target = NIGHTLY_RUN_INVENTORY_TARGET, key = undefined) {
    // Manual-key control (Sam, 12-16): the record clears only the occurrence stored under the target's own key.
    return key === targetKey(target) && claimIsInventoryTarget(claim, target) && plain(record) && record.schema === SCHEMA && record.slot === `${date}T03:00:00Z` &&
        claim.slot === record.slot && record.runId === claim.runId && record.attempt === 1 && claim.attempt === 1 &&
        record.sourceSha === claim.sourceSha && record.servedSha === claim.servedSha && record.outcome === 'cleared' &&
        plain(record.evidence) && Object.keys(record.evidence).sort().join() === [...SOURCES].sort().join() &&
        SOURCES.every(k => record.evidence[k] === 0) && plain(record.inventory) && RUN.test(record.inventory.runId ?? '') &&
        record.inventory.runId !== claim.runId && record.inventory.attempt === 1 && SHA.test(record.inventory.sha ?? '');
}

const GIT = `/repos/${REPO}/git`;
const STATE_REF = 'refs/heads/nightly-regression-state';

/**
 * Writes the record once on the nightly state ref, beside the claim it clears (the recovery writer's rules): the claim file
 * must already be there and match exactly (read, never rewritten), run.json must not exist, one non-forced fast-forward
 * commit, and a readback. Any doubt before the ref update refuses; any doubt after it is 'unconfirmed', never retried.
 */
async function writeRunInventoryRecord({ claim, record, api, target = NIGHTLY_RUN_INVENTORY_TARGET } = {}) {
    const no = (reason) => ({ written: false, reason });
    const date = typeof claim?.slot === 'string' ? claim.slot.slice(0, 10) : '';
    if (typeof api !== 'function' || !claimIsInventoryTarget(claim, target) ||
        !runInventoryClears(record, claim, date, target, targetKey(target)))
        return no('nightly-run-inventory-record-unbound');
    let refUpdateSent = false;
    const unconfirmed = { written: 'unconfirmed', reason: 'nightly-run-inventory-write-unconfirmed' };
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
        const key = claimKeyIn(listed.tree, claim);
        if (key === null) return no('nightly-run-inventory-claim-missing');
        if (key !== targetKey(target)) return no('nightly-run-inventory-claim-key-mismatch');
        const file = `recovery/${key}/run.json`;
        if (listed.tree.some(item => item.path === file)) return no('nightly-run-inventory-record-already-written');
        if (listed.tree.some(item => item.path === `cleanup/${key}.json`)) return no('nightly-run-inventory-cleanup-record-exists');
        const claimItem = listed.tree.find(item => item.path === `occurrence/${key}.json` && item.type === 'blob');
        if (!SHA.test(claimItem?.sha ?? '')) return no('nightly-run-inventory-claim-missing');
        const blob = await api('GET', `${GIT}/blobs/${claimItem.sha}`);
        const stored = blob?.encoding === 'base64' && typeof blob.content === 'string'
            ? JSON.parse(Buffer.from(blob.content, 'base64').toString('utf8')) : null;
        if (blob?.sha !== claimItem.sha || JSON.stringify(stored) !== JSON.stringify(claim))
            return no('nightly-run-inventory-claim-mismatch');
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: [
            { path: file, mode: '100644', type: 'blob', content: `${JSON.stringify(record)}\n` },
        ] });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly run inventory ${claim.slot}`,
            tree: tree.sha, parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        const back = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        if (back?.ref !== STATE_REF || back.object?.sha !== commit.sha) return unconfirmed;
        return { written: true, stateCommit: commit.sha };
    } catch {
        return refUpdateSent ? unconfirmed : no('nightly-run-inventory-record-not-confirmed');
    }
}

module.exports = { targetKey, NIGHTLY_RUN_INVENTORY_TARGET, claimIsInventoryTarget, buildRunInventoryRecord, buildPreservedInventoryRecord, runInventoryClears,
    writeRunInventoryRecord };
