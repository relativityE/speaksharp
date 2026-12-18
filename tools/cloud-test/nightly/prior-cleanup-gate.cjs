"use strict";
/**
 * Before a nightly claims today's slot, every claim on the state ref since a verified baseline must show proven cleanup for
 * each leg it launched, or a recovery bound to that exact run, attempt and leg (Sam, 12-13, after J7.a in run 49002004878
 * launched and ended with cleanup not run). Missing, unreadable or unknown evidence refuses: an expired Actions artifact,
 * or a run that died before its cleanup writer, can never read as clean.
 *
 * Pure. The caller reads the state tree into `files` (path -> parsed JSON, or UNREADABLE) and calls this before claim().
 *   occurrence/<key>.json         the claim (nightly-state-claim.cjs). <key> is the UTC date for a scheduled night and
 *                                 <date>-run-<runId> for a manual run (occurrence-key.cjs); every one is checked.
 *   cleanup/<key>.json            every issuer leg as {mayHaveLaunched, cleanup}, written once by the protected writer
 *
 * Admission means a leg MAY have launched (it may have created an account), whatever `executed` later said. A leg clears
 * only with exact complete cleanup proof ('complete') or trusted pre-action no-effects proof ('no-effects'). Anything
 * else is 'unproven' and blocks until a bound recovery exists. The record must name exactly the issuer's leg set.
 *   recovery/<key>/<leg>.json     a bound recovery that clears one leg
 *   plan/<key>.json               a subset night's plan, written with its claim (Sam 12-17). Its record must name exactly
 *                                 the plan's legs; with no plan file it must name the full issuer set. A plan that does
 *                                 not verify or binds another run refuses: it never falls back to either set.
 */
const { REQUIRED } = require('./schedule-node-contract.cjs');
const { runInventoryClears } = require('./nightly-run-inventory-record.cjs');
const { parseOccurrencePath } = require('./occurrence-key.cjs');
const { expectedLegsFor } = require('./test-selection.cjs');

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

// `inventoryTarget` exists for the historical Dec 12 assertions only; production callers never pass it (the reviewed constant).
function priorCleanupAdmission({ baselineDate, files, inventoryTarget } = {}) {
    if (!DATE.test(baselineDate ?? '') || !plain(files)) return deny('nightly-prior-cleanup-scope-invalid');
    const keys = [];
    for (const p of Object.keys(files)) {
        const o = parseOccurrencePath(p);
        if (o && o.date >= baselineDate) keys.push(o);
    }
    keys.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    for (const { key, date, runId } of keys) {
        const claim = files[`occurrence/${key}.json`];
        if (!plain(claim) || claim.schema !== 'speaksharp-nightly-claim/v1' || claim.slot !== `${date}T03:00:00Z` ||
            !RUN.test(claim.runId ?? '') || (runId !== null && claim.runId !== runId) || claim.attempt !== 1 ||
            !SHA.test(claim.sourceSha ?? '') || !SHA.test(claim.servedSha ?? ''))
            return deny('nightly-prior-claim-unreadable', { slot: key });
        const stored = files[`plan/${key}.json`];
        if (stored === UNREADABLE) return deny('nightly-prior-plan-unreadable', { slot: key });
        const planned = stored === undefined ? null : expectedLegsFor(claim, stored);
        if (stored !== undefined && planned === null) return deny('nightly-prior-plan-unverified', { slot: key });
        const expected = planned === null ? EXPECTED : [...planned].sort().join('\n');
        const record = files[`cleanup/${key}.json`];
        if (record === undefined) {
            // PO, 12-15: a night with no cleanup record (it died before its writer) clears only by ONE bound run-wide
            // inventory proving nothing of that run remains today: its own outcome, never a leg's complete/no-effects.
            const inventory = files[`recovery/${key}/run.json`];
            if (inventory === undefined) return deny('nightly-prior-cleanup-record-missing', { slot: key });
            if (inventory === UNREADABLE) return deny('nightly-prior-recovery-unreadable', { slot: key });
            if (!runInventoryClears(inventory, claim, date, inventoryTarget, key)) return deny('nightly-prior-run-inventory-unproven', { slot: key });
            for (const p of Object.keys(files))
                if (p.startsWith(`recovery/${key}/`) && files[p] === UNREADABLE)
                    return deny('nightly-prior-recovery-unreadable', { slot: key });
            continue;
        }
        if (record?.schema !== 'speaksharp-nightly-cleanup/v1' || !bindsTo(record, claim, date) || !plain(record.legs) ||
            Object.keys(record.legs).sort().join('\n') !== expected)
            return deny('nightly-prior-cleanup-record-unverified', { slot: key });
        for (const [leg, state] of Object.entries(record.legs)) {
            if (!plain(state) || typeof state.mayHaveLaunched !== 'boolean' || !CLEANUP.has(state.cleanup) ||
                (!state.mayHaveLaunched && state.cleanup === 'complete'))
                return deny('nightly-prior-launch-evidence-unknown', { slot: key, leg });
            if (CLEARED.has(state.cleanup)) continue;
            const rec = files[`recovery/${key}/${leg}.json`];
            if (rec === UNREADABLE) return deny('nightly-prior-recovery-unreadable', { slot: key, leg });
            const recovered = rec?.schema === 'speaksharp-nightly-recovery/v1' && bindsTo(rec, claim, date) &&
                rec.leg === leg && rec.outcome === 'cleared';
            if (!recovered) return deny('nightly-prior-cleanup-unproven', { slot: key, leg });
        }
        // A recovery file that cannot be read blocks even for a leg that needed none: the state is not fully known.
        for (const p of Object.keys(files))
            if (p.startsWith(`recovery/${key}/`) && files[p] === UNREADABLE)
                return deny('nightly-prior-recovery-unreadable', { slot: key });
    }
    return { admitted: true, checked: keys.length };
}

module.exports = { priorCleanupAdmission, UNREADABLE };
