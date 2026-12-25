"use strict";
/**
 * #2225 (PO 12-16; Sam's design review 12-16): the one state write that finishes the J7.c recovery of manual occurrence
 * 2026-12-16-run-49809044924, re-runnable after any crash until it converges.
 *
 * That night died before its cleanup writer, so the state ref holds only its claim. The gate admits it only with BOTH
 *   cleanup/<key>.json        the issuer's own record, J7.c `unproven`. Its exact bytes are Sam's independent replay of the
 *                             canonical writer against the run's original claim and needs (writer job 153519482551), pinned
 *                             here by SHA-256 and never rebuilt
 *   recovery/<key>/J7.c.json  the committed recovery of the one audited account (buildRecoveryRecord), the only thing that
 *                             clears J7.c
 * Both are written in ONE non-forced commit on top of the state head that was read (compare-and-swap), then read back.
 * Re-run: a file already there is never rewritten. The base must be byte-identical to the pin and the recovery file must
 * itself clear this exact claim and leg (clearsLeg; an earlier dispatch's provenance is kept as stored). Only missing files
 * are written; none missing is `written: 'existing'` with zero writes. Any other existing bytes refuse.
 *
 * No database or Auth access here: the caller proves the account gone before building `record`. Holds no token.
 */
const { createHash } = require('node:crypto');
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { NIGHTLY_LEG_RECOVERY_TARGET, J1E_RECOVERY_TARGET, J1AB_RECOVERY_TARGET, targetKey, claimIsTarget, clearsLeg, readJsonBlob } = require('./nightly-recovery-record.cjs');

const SHA = /^[a-f0-9]{40}$/;
const GIT = '/repos/relativityE/speaksharp/git';
const STATE_REF = 'refs/heads/nightly-regression-state';

/**
 * Sam, 12-16 21:51 EST: the exact retained cleanup bytes for this occurrence, replayed by the canonical writer from the run's
 * original claim and needs (writer job 153519482551), with the final LF. Pinned input, never generated: REQUIRED only
 * validates that the leg set is exactly the issuer's (see convergeRecoveryState). 18 complete, 4 no-effects, J7.c unproven.
 */
const DEC16_CLEANUP_BASE_BYTES = '{"schema":"speaksharp-nightly-cleanup/v1","slot":"2026-12-16T03:00:00Z","runId":"49809044924","attempt":1,"sourceSha":"1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0","servedSha":"1bfc0c4c5d794974c28d45bb3d009d4d33dbd7e0","legs":{"J1.a":{"mayHaveLaunched":true,"cleanup":"complete"},"J1.b":{"mayHaveLaunched":true,"cleanup":"complete"},"J1.c":{"mayHaveLaunched":true,"cleanup":"complete"},"J1.d":{"mayHaveLaunched":true,"cleanup":"complete"},"J1.e":{"mayHaveLaunched":true,"cleanup":"complete"},"J1.f":{"mayHaveLaunched":true,"cleanup":"complete"},"J2":{"mayHaveLaunched":true,"cleanup":"complete"},"J3.a":{"mayHaveLaunched":true,"cleanup":"complete"},"J3.b":{"mayHaveLaunched":true,"cleanup":"complete"},"J4.a":{"mayHaveLaunched":true,"cleanup":"complete"},"J4.b":{"mayHaveLaunched":true,"cleanup":"complete"},"J5.a":{"mayHaveLaunched":true,"cleanup":"complete"},"J5.b":{"mayHaveLaunched":true,"cleanup":"complete"},"J5.c":{"mayHaveLaunched":true,"cleanup":"complete"},"J6":{"mayHaveLaunched":true,"cleanup":"complete"},"J7.a":{"mayHaveLaunched":true,"cleanup":"complete"},"J7.b":{"mayHaveLaunched":true,"cleanup":"complete"},"J7.c":{"mayHaveLaunched":true,"cleanup":"unproven"},"J7.d":{"mayHaveLaunched":true,"cleanup":"complete"},"J8.a":{"mayHaveLaunched":true,"cleanup":"no-effects"},"J8.b":{"mayHaveLaunched":true,"cleanup":"no-effects"},"J8.c":{"mayHaveLaunched":true,"cleanup":"no-effects"},"J9.a":{"mayHaveLaunched":true,"cleanup":"no-effects"}}}\n';
const DEC16_CLEANUP_BASE_SHA256 = '5b946825160f334c796e628b436b84a20b8e9e519f3cb1f89944c10bd03f41ef';
const DEC16_CLEANUP_BASE = Object.freeze(JSON.parse(DEC16_CLEANUP_BASE_BYTES));

const DEC19_CLEANUP_BASE_BYTES = "{\"schema\":\"speaksharp-nightly-cleanup/v1\",\"slot\":\"2026-12-19T03:00:00Z\",\"runId\":\"50509789181\",\"attempt\":1,\"sourceSha\":\"98c9b9b445161b0cda58b941b005316c763054f2\",\"servedSha\":\"f5512d53b45feba10e74b6f8bff158c26719cafe\",\"legs\":{\"J1.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.e\":{\"mayHaveLaunched\":true,\"cleanup\":\"unproven\"},\"J1.f\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J2\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J3.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J3.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J4.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J4.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J5.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J5.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J5.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J6\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J7.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J7.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J7.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J7.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J8.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J8.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J8.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"},\"J9.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"no-effects\"}}}\n";
const DEC19_CLEANUP_BASE_SHA256 = '6860e282894028708014ec6b68849d93305791c2b8d0bd5a9581d6e34c8ff91a';
const DEC19_CLEANUP_BASE = Object.freeze(JSON.parse(DEC19_CLEANUP_BASE_BYTES));

// Run 51804393186: the cleanup record its own writer stored, J1.a and J1.b unproven (J1AB_RECOVERY_TARGET).
const DEC25_CLEANUP_BASE_BYTES = "{\"schema\":\"speaksharp-nightly-cleanup/v1\",\"slot\":\"2026-12-25T03:00:00Z\",\"runId\":\"51804393186\",\"attempt\":1,\"sourceSha\":\"21ee29d367cdcf2afce61e55fd73b4e5fd14e13c\",\"servedSha\":\"21ee29d367cdcf2afce61e55fd73b4e5fd14e13c\",\"legs\":{\"J1.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"unproven\"},\"J1.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"unproven\"},\"J1.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.e\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J1.f\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J2\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J3.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J3.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J4.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J4.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J5.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J6\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J7.d\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J8.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J8.b\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J8.c\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"},\"J9.a\":{\"mayHaveLaunched\":true,\"cleanup\":\"complete\"}}}\n";
const DEC25_CLEANUP_BASE_SHA256 = '3fc7b66076541e39c46ef805ffa3369eaf12394c600f64cc083fcc85985af183';
const DEC25_CLEANUP_BASE = Object.freeze(JSON.parse(DEC25_CLEANUP_BASE_BYTES));

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

async function readBlobText(api, item) {
    if (item?.type !== 'blob' || !SHA.test(item.sha ?? '')) return null;
    const blob = await api('GET', `${GIT}/blobs/${item.sha}`);
    if (blob?.sha !== item.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string') return null;
    return Buffer.from(blob.content, 'base64').toString('utf8');
}

async function convergeRecoveryState(input = {}) {
    const no = (reason) => ({ written: false, reason });
    // Sam, #2225 review 1: the built-in bytes and hash are the only authority. A caller can never supply its own base or
    // pin (a modified outcome plus its own matching hash would otherwise pass).
    if (['base', 'baseBytes', 'baseSha256'].some(k => Object.prototype.hasOwnProperty.call(input, k))) return no('nightly-recovery-base-override');
    const { claim, record, api, target = NIGHTLY_LEG_RECOVERY_TARGET } = input;
    const j1e = targetKey(target) === targetKey(J1E_RECOVERY_TARGET) && target.leg === J1E_RECOVERY_TARGET.leg;
    if (j1e && !claimIsTarget(claim, J1E_RECOVERY_TARGET)) return no('nightly-recovery-claim-unbound');
    // Run 51804393186's J1 records are written only together, by convergeJ1abRecoveryState.
    if (targetKey(target) === targetKey(J1AB_RECOVERY_TARGET)) return no('nightly-recovery-target-not-single');
    const bytes = j1e ? DEC19_CLEANUP_BASE_BYTES : DEC16_CLEANUP_BASE_BYTES;
    let base;
    try { base = JSON.parse(bytes); } catch { return no('nightly-recovery-base-unpinned'); }
    if (typeof api !== 'function' || !claimIsTarget(claim, target)) return no('nightly-recovery-claim-unbound');
    if (sha256(bytes) !== (j1e ? DEC19_CLEANUP_BASE_SHA256 : DEC16_CLEANUP_BASE_SHA256) || base.slot !== claim.slot || base.runId !== claim.runId || base.attempt !== claim.attempt ||
        base.sourceSha !== claim.sourceSha || base.servedSha !== claim.servedSha || base.legs?.[target.leg]?.cleanup !== 'unproven' ||
        base.legs === null || typeof base.legs !== 'object' || Object.keys(base.legs).sort().join('\n') !== [...REQUIRED].sort().join('\n'))
        return no('nightly-recovery-base-unpinned');
    if (!clearsLeg(record, claim, target)) return no('nightly-recovery-record-unbound');
    let refUpdateSent = false;
    try {
        const head = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        const old = head?.object?.sha;
        if (head?.ref !== STATE_REF || head.object?.type !== 'commit' || !SHA.test(old ?? '')) return no('nightly-state-ref-unverified');
        const parent = await api('GET', `${GIT}/commits/${old}`);
        const oldTree = parent?.tree?.sha;
        if (parent?.sha !== old || !SHA.test(oldTree ?? '')) return no('nightly-state-head-mismatch');
        const listed = await api('GET', `${GIT}/trees/${oldTree}?recursive=1`);
        if (listed?.sha !== oldTree || listed.truncated !== false || !Array.isArray(listed.tree)) return no('nightly-state-tree-unverified');
        const key = targetKey(target);
        if (key === null) return no('nightly-recovery-claim-key-invalid');
        const at = (path) => listed.tree.find(item => item.path === path);
        const claimText = await readBlobText(api, at(`occurrence/${key}.json`));
        if (claimText === null) return no('nightly-recovery-claim-missing');
        let stored;
        try { stored = JSON.parse(claimText); } catch { return no('nightly-recovery-claim-mismatch'); }
        if (JSON.stringify(stored) !== JSON.stringify(claim)) return no('nightly-recovery-claim-mismatch');
        const writes = [];
        const cleanupPath = `cleanup/${key}.json`;
        if (at(cleanupPath)) {
            if (await readBlobText(api, at(cleanupPath)) !== bytes) return no('nightly-recovery-base-differs');
        } else if (j1e) return no('nightly-recovery-base-missing');
        else writes.push({ path: cleanupPath, mode: '100644', type: 'blob', content: bytes });
        const recoveryPath = `recovery/${key}/${target.leg}.json`;
        if (at(recoveryPath)) {
            if (!clearsLeg(await readJsonBlob(api, at(recoveryPath)).catch(() => null), claim, target))
                return no('nightly-recovery-record-already-written');
        } else writes.push({ path: recoveryPath, mode: '100644', type: 'blob', content: `${JSON.stringify(record)}\n` });
        if (writes.length === 0) return { written: 'existing', stateCommit: old };
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: writes });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly recovery ${claim.slot} ${target.leg}`,
            tree: tree.sha, parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        const back = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        if (back?.ref !== STATE_REF || back.object?.sha !== commit.sha) return { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' };
        return { written: true, stateCommit: commit.sha, paths: writes.map(w => w.path) };
    } catch {
        // After the ref update was sent the outcome is unknown: a re-run reads the state and converges, never forces.
        return refUpdateSent ? { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' }
            : no('nightly-recovery-record-not-confirmed');
    }
}

/**
 * Run 51804393186 (J1.a and J1.b, one account): BOTH records in ONE tree, ONE commit and ONE non-forced ref update, or none. The
 * stored cleanup record must already be exactly the pinned base (it is never written here); the claim must be exactly the stored
 * occurrence claim. A record already stored must clear its leg, or the write is refused; a converged state writes nothing. A ref
 * that moved after the read is a lost race: the non-forced update fails and the outcome is unconfirmed, never partial.
 */
async function convergeJ1abRecoveryState(input = {}) {
    const no = (reason) => ({ written: false, reason });
    if (['base', 'baseBytes', 'baseSha256', 'target'].some(k => Object.prototype.hasOwnProperty.call(input, k))) return no('nightly-recovery-base-override');
    const { claim, records, api } = input;
    const t = J1AB_RECOVERY_TARGET;
    if (typeof api !== 'function' || !claimIsTarget(claim, t)) return no('nightly-recovery-claim-unbound');
    let base;
    try { base = JSON.parse(DEC25_CLEANUP_BASE_BYTES); } catch { return no('nightly-recovery-base-unpinned'); }
    if (sha256(DEC25_CLEANUP_BASE_BYTES) !== DEC25_CLEANUP_BASE_SHA256 || base.slot !== claim.slot || base.runId !== claim.runId || base.attempt !== claim.attempt ||
        base.sourceSha !== claim.sourceSha || base.servedSha !== claim.servedSha || !t.legs.every(leg => base.legs?.[leg]?.cleanup === 'unproven') ||
        base.legs === null || typeof base.legs !== 'object' || Object.keys(base.legs).sort().join('\n') !== [...REQUIRED].sort().join('\n'))
        return no('nightly-recovery-base-unpinned');
    if (!Array.isArray(records) || records.length !== t.legs.length ||
        !t.legs.every((leg, i) => clearsLeg(records[i], claim, { ...t, leg }))) return no('nightly-recovery-record-unbound');
    // Both records come from ONE bound proof: the same producer run, attempt and commit.
    const sameProof = (a, b) => JSON.stringify(a?.recovery) === JSON.stringify(b?.recovery);
    if (!sameProof(records[0], records[1])) return no('nightly-recovery-record-unbound');
    let refUpdateSent = false;
    try {
        const head = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        const old = head?.object?.sha;
        if (head?.ref !== STATE_REF || head.object?.type !== 'commit' || !SHA.test(old ?? '')) return no('nightly-state-ref-unverified');
        const parent = await api('GET', `${GIT}/commits/${old}`);
        const oldTree = parent?.tree?.sha;
        if (parent?.sha !== old || !SHA.test(oldTree ?? '')) return no('nightly-state-head-mismatch');
        const listed = await api('GET', `${GIT}/trees/${oldTree}?recursive=1`);
        if (listed?.sha !== oldTree || listed.truncated !== false || !Array.isArray(listed.tree)) return no('nightly-state-tree-unverified');
        const key = targetKey(t);
        if (key === null) return no('nightly-recovery-claim-key-invalid');
        const at = (path) => listed.tree.find(item => item.path === path);
        const claimText = await readBlobText(api, at(`occurrence/${key}.json`));
        if (claimText === null) return no('nightly-recovery-claim-missing');
        let stored;
        try { stored = JSON.parse(claimText); } catch { return no('nightly-recovery-claim-mismatch'); }
        if (JSON.stringify(stored) !== JSON.stringify(claim)) return no('nightly-recovery-claim-mismatch');
        const cleanupPath = `cleanup/${key}.json`;
        if (!at(cleanupPath)) return no('nightly-recovery-base-missing');
        if (await readBlobText(api, at(cleanupPath)) !== DEC25_CLEANUP_BASE_BYTES) return no('nightly-recovery-base-differs');
        // Both absent: write both. Both present, each clearing its leg from one and the same bound proof: converged. Anything else
        // (one of the two, a record that does not clear, two proofs) holds: a partial state is never completed from another proof.
        const paths = t.legs.map(leg => `recovery/${key}/${leg}.json`);
        const present = paths.filter(path => at(path));
        if (present.length === t.legs.length) {
            const stored = await Promise.all(paths.map(path => readJsonBlob(api, at(path)).catch(() => null)));
            if (!t.legs.every((leg, i) => clearsLeg(stored[i], claim, { ...t, leg })) || !sameProof(stored[0], stored[1]))
                return no('nightly-recovery-record-already-written');
            return { written: 'existing', stateCommit: old };
        }
        if (present.length !== 0) return no('nightly-recovery-record-partial');
        const writes = paths.map((path, i) => ({ path, mode: '100644', type: 'blob', content: `${JSON.stringify(records[i])}\n` }));
        const tree = await api('POST', `${GIT}/trees`, { base_tree: oldTree, tree: writes });
        if (!SHA.test(tree?.sha ?? '') || tree.sha === oldTree) return no('nightly-state-new-tree-unverified');
        const commit = await api('POST', `${GIT}/commits`, { message: `Record nightly recovery ${claim.slot} ${t.legs.join(' ')}`,
            tree: tree.sha, parents: [old] });
        if (!SHA.test(commit?.sha ?? '') || commit.tree?.sha !== tree.sha || !Array.isArray(commit.parents) ||
            commit.parents.length !== 1 || commit.parents[0]?.sha !== old) return no('nightly-state-commit-unverified');
        refUpdateSent = true;
        await api('PATCH', `${GIT}/refs/heads/nightly-regression-state`, { sha: commit.sha, force: false });
        const back = await api('GET', `${GIT}/ref/heads/nightly-regression-state`);
        if (back?.ref !== STATE_REF || back.object?.sha !== commit.sha) return { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' };
        return { written: true, stateCommit: commit.sha, paths: writes.map(w => w.path) };
    } catch {
        return refUpdateSent ? { written: 'unconfirmed', reason: 'nightly-recovery-write-unconfirmed' }
            : no('nightly-recovery-record-not-confirmed');
    }
}

module.exports = { convergeJ1abRecoveryState, DEC16_CLEANUP_BASE, DEC16_CLEANUP_BASE_BYTES, DEC16_CLEANUP_BASE_SHA256, DEC19_CLEANUP_BASE, DEC25_CLEANUP_BASE, DEC25_CLEANUP_BASE_BYTES, DEC25_CLEANUP_BASE_SHA256, convergeRecoveryState };
