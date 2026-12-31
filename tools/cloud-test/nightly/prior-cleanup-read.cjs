"use strict";
/**
 * Reads every claim, cleanup and recovery record dated on or after the verified baseline from the nightly state ref, for
 * prior-cleanup-gate.cjs. Read-only. The state head must descend from the pinned baseline commit, the tree listing must
 * be complete, and a record that cannot be fetched or parsed is passed on as UNREADABLE, so the gate refuses.
 */
const { UNREADABLE, priorCleanupAdmission } = require('./prior-cleanup-gate.cjs');
const { recordNeverLaunched } = require('./never-launched-cleanup.cjs');
const { recordExecutedRun } = require('./executed-run-cleanup.cjs');

const REPO = 'relativityE/speaksharp';
const API = `/repos/${REPO}/git`;
const REF = 'refs/heads/nightly-regression-state';
const SHA = /^[a-f0-9]{40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX = 16 * 1024;
// A subset night's stored plan (Sam 12-17) lists its tests, so it may exceed a record's size; it is still bounded.
const MAX_PLAN = 128 * 1024;
// <key> is the UTC date (scheduled night) or <date>-run-<runId> (a manual run, occurrence-key.cjs). Both are read: a
// manual run's records skipped here would never reach the gate, and its unproven cleanup would pass unseen.
const KEY = String.raw`(\d{4}-\d{2}-\d{2})(?:-run-[1-9]\d{0,15})?`;
const RECORD = new RegExp(String.raw`^(?:occurrence\/${KEY}\.json|cleanup\/${KEY}\.json|plan\/${KEY}\.json|recovery\/${KEY}\/(?:[A-Z][A-Za-z0-9.]{0,7}|run)\.json)$`);

async function readPriorCleanupFiles({ api, baselineCommit, baselineDate } = {}) {
    if (typeof api !== 'function' || !SHA.test(baselineCommit ?? '') || !DATE.test(baselineDate ?? ''))
        return { read: false, reason: 'nightly-cleanup-baseline-not-installed' };
    try {
        const head = await api('GET', `${API}/ref/heads/nightly-regression-state`);
        const tip = head?.object?.sha;
        if (head?.ref !== REF || head.object?.type !== 'commit' || !SHA.test(tip ?? ''))
            return { read: false, reason: 'nightly-state-ref-unverified' };
        const cmp = await api('GET', `/repos/${REPO}/compare/${baselineCommit}...${tip}`);
        if (!['ahead', 'identical'].includes(cmp?.status) || cmp.behind_by !== 0 || cmp.base_commit?.sha !== baselineCommit)
            return { read: false, reason: 'nightly-cleanup-baseline-not-ancestor' };
        const commit = await api('GET', `${API}/commits/${tip}`);
        const treeSha = commit?.tree?.sha;
        if (commit?.sha !== tip || !SHA.test(treeSha ?? '')) return { read: false, reason: 'nightly-state-head-mismatch' };
        const listed = await api('GET', `${API}/trees/${treeSha}?recursive=1`);
        if (listed?.sha !== treeSha || listed.truncated !== false || !Array.isArray(listed.tree))
            return { read: false, reason: 'nightly-state-tree-unverified' };
        const files = {};
        for (const item of listed.tree) {
            const m = RECORD.exec(item?.path ?? '');
            if (!m || (m[1] ?? m[2] ?? m[3]) < baselineDate) continue;
            if (item.type !== 'blob' || !SHA.test(item.sha ?? '')) { files[item.path] = UNREADABLE; continue; }
            files[item.path] = await readBlob(api, item.sha, item.path.startsWith('plan/') ? MAX_PLAN : MAX);
        }
        return { read: true, files, stateHead: tip };
    } catch {
        return { read: false, reason: 'nightly-cleanup-state-unavailable' };
    }
}

async function readBlob(api, sha, max = MAX) {
    try {
        const b = await api('GET', `${API}/blobs/${sha}`);
        if (b?.sha !== sha || b.encoding !== 'base64' || !Number.isSafeInteger(b.size) || b.size < 1 || b.size > max ||
            typeof b.content !== 'string') return UNREADABLE;
        const bytes = Buffer.from(b.content, 'base64');
        if (bytes.length !== b.size) return UNREADABLE;
        const v = JSON.parse(bytes.toString('utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : UNREADABLE;
    } catch {
        return UNREADABLE;
    }
}

/**
 * The issuer's pre-claim step: read the state since the baseline, then decide. Returns the state head the decision was
 * made on, so the claim can be pinned to it. A claim whose run GitHub proves never started a leg first gets its missing
 * cleanup record (never-launched-cleanup.cjs), once, and run 53012000944 gets the one its own writer could not save
 * (executed-run-cleanup.cjs); the whole state is then read and decided again by the same gate.
 */
async function admitAfterPriorCleanup({ api, env, inventoryTarget, wait } = {}) {
    const baselineCommit = env?.NIGHTLY_CLEANUP_BASELINE_COMMIT;
    const baselineDate = env?.NIGHTLY_CLEANUP_BASELINE_DATE;
    let prior = await readPriorCleanupFiles({ api, baselineCommit, baselineDate });
    if (!prior.read) return { admitted: false, reason: prior.reason };
    let decided = priorCleanupAdmission({ baselineDate, files: prior.files, inventoryTarget });
    const missing = { key: decided.slot, files: prior.files, stateHead: prior.stateHead, api, wait };
    if (decided.reason === 'nightly-prior-cleanup-record-missing' && (await recordNeverLaunched(missing) || await recordExecutedRun(missing))) {
        prior = await readPriorCleanupFiles({ api, baselineCommit, baselineDate });
        if (!prior.read) return { admitted: false, reason: prior.reason };
        decided = priorCleanupAdmission({ baselineDate, files: prior.files, inventoryTarget });
    }
    if (!decided.admitted) return { admitted: false, reason: decided.reason };
    return { admitted: true, stateHead: prior.stateHead };
}

/**
 * Wraps the claim's API so the claim only proceeds on the exact state head the cleanup decision read. If the state ref
 * moved in between, the wrapped read throws and the claim refuses (nightly-state-claim.cjs fails closed on any throw).
 */
function pinStateHead(api, stateHead) {
    if (typeof api !== 'function' || !SHA.test(stateHead ?? '')) throw Error('nightly-cleanup-state-head-unpinned');
    let firstRefRead = true;
    return async (method, endpoint, body) => {
        const r = await api(method, endpoint, body);
        // Only the claim's first ref read is the parent it builds on; its later readback must see the new commit.
        if (firstRefRead && method === 'GET' && endpoint === `${API}/ref/heads/nightly-regression-state`) {
            firstRefRead = false;
            if (r?.object?.sha !== stateHead) throw Error('nightly-state-moved-since-cleanup-check');
        }
        return r;
    };
}

module.exports = { readPriorCleanupFiles, admitAfterPriorCleanup, pinStateHead };
