"use strict";
/**
 * Before a nightly claims today's slot, every claim on the state ref since a verified baseline must show proven cleanup for
 * each leg it launched, or a recovery bound to that exact run, attempt and leg (Sam, 12-13, after J7.a in run 49002004878
 * launched and ended with cleanup not run). Missing, unreadable or unknown evidence refuses: an expired Actions artifact,
 * or a run that died before its cleanup writer, can never read as clean.
 *
 * Pure. The caller reads the state tree into `files` (path -> parsed JSON, or UNREADABLE) and calls this before claim().
 *   occurrence/<date>.json        the slot claim (nightly-state-claim.cjs)
 *   cleanup/<date>.json           every issuer leg as {mayHaveLaunched, cleanup}, written once by the protected writer
 *
 * Admission means a leg MAY have launched (it may have created an account), whatever `executed` later said. A leg clears
 * only with exact complete cleanup proof ('complete') or trusted pre-action no-effects proof ('no-effects'). Anything
 * else is 'unproven' and blocks until a bound recovery exists. The record must name exactly the issuer's leg set.
 *   recovery/<date>/<leg>.json    a bound recovery that clears one leg
 */
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { runInventoryClears } = require('./nightly-run-inventory-record.cjs');

const UNREADABLE = Symbol('unreadable');
const EXPECTED = [...REQUIRED].sort().join('\n');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA = /^[a-f0-9]{40}$/;
const RUN = /^[1-9]\d{0,15}$/;
const CLEANUP = new Set(['complete', 'no-effects', 'unproven']);
const CLEARED = new Set(['complete', 'no-effects']);
const deny = (reason, extra = {}) => ({ admitted: false, reason, ...extra });
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function bindsTo(record, claim, date) {
    return plain(record) && record.slot === `${date}T03:00:00Z` && record.runId === claim.runId &&
        record.attempt === claim.attempt && record.sourceSha === claim.sourceSha && record.servedSha === claim.servedSha;
}

function priorCleanupAdmission({ baselineDate, files } = {}) {
    if (!DATE.test(baselineDate ?? '') || !plain(files)) return deny('nightly-prior-cleanup-scope-invalid');
    const dates = [];
    for (const p of Object.keys(files)) {
        const m = /^occurrence\/(\d{4}-\d{2}-\d{2})\.json$/.exec(p);
        if (m && m[1] >= baselineDate) dates.push(m[1]);
    }
    dates.sort();
    for (const date of dates) {
        const claim = files[`occurrence/${date}.json`];
        if (!plain(claim) || claim.schema !== 'speaksharp-nightly-claim/v1' || claim.slot !== `${date}T03:00:00Z` ||
            !RUN.test(claim.runId ?? '') || claim.attempt !== 1 || !SHA.test(claim.sourceSha ?? '') || !SHA.test(claim.servedSha ?? ''))
            return deny('nightly-prior-claim-unreadable', { slot: date });
        const record = files[`cleanup/${date}.json`];
        if (record === undefined) {
            // PO, 12-15: a night with no cleanup record (it died before its writer) clears only by ONE bound run-wide
            // inventory proving nothing of that run remains today: its own outcome, never a leg's complete/no-effects.
            const inventory = files[`recovery/${date}/run.json`];
            if (inventory === undefined) return deny('nightly-prior-cleanup-record-missing', { slot: date });
            if (inventory === UNREADABLE) return deny('nightly-prior-recovery-unreadable', { slot: date });
            if (!runInventoryClears(inventory, claim, date)) return deny('nightly-prior-run-inventory-unproven', { slot: date });
            for (const p of Object.keys(files))
                if (p.startsWith(`recovery/${date}/`) && files[p] === UNREADABLE)
                    return deny('nightly-prior-recovery-unreadable', { slot: date });
            continue;
        }
        if (record?.schema !== 'speaksharp-nightly-cleanup/v1' || !bindsTo(record, claim, date) || !plain(record.legs) ||
            Object.keys(record.legs).sort().join('\n') !== EXPECTED)
            return deny('nightly-prior-cleanup-record-unverified', { slot: date });
        for (const [leg, state] of Object.entries(record.legs)) {
            if (!plain(state) || typeof state.mayHaveLaunched !== 'boolean' || !CLEANUP.has(state.cleanup) ||
                (!state.mayHaveLaunched && state.cleanup === 'complete'))
                return deny('nightly-prior-launch-evidence-unknown', { slot: date, leg });
            if (CLEARED.has(state.cleanup)) continue;
            const rec = files[`recovery/${date}/${leg}.json`];
            if (rec === UNREADABLE) return deny('nightly-prior-recovery-unreadable', { slot: date, leg });
            const recovered = rec?.schema === 'speaksharp-nightly-recovery/v1' && bindsTo(rec, claim, date) &&
                rec.leg === leg && rec.outcome === 'cleared';
            if (!recovered) return deny('nightly-prior-cleanup-unproven', { slot: date, leg });
        }
        // A recovery file that cannot be read blocks even for a leg that needed none: the state is not fully known.
        for (const p of Object.keys(files))
            if (p.startsWith(`recovery/${date}/`) && files[p] === UNREADABLE)
                return deny('nightly-prior-recovery-unreadable', { slot: date });
    }
    return { admitted: true, checked: dates.length };
}

module.exports = { priorCleanupAdmission, UNREADABLE };
