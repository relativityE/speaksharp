"use strict";
// The parent's own witness of ONE claim an ordinary nightly leg makes about a saved take, read before the test deletes its
// account. First use: J4.a, "after the lost save and one Retry, exactly one take is saved".
//
// Why it exists: the browser test checks that claim itself, and the parent only ever saw the test's receipt. A passing
// receipt plus a verified cleanup proves the account is gone; it does not independently prove the take saved once.
//
// What it may rely on:
//   - the OWNER comes from the parent's reservation (reservedOwner), fixed before the child starts. Nothing the child writes
//     names the account: the exact address is looked up in a complete listing, re-read by id, and must carry exactly this
//     run's binding (app_metadata.ct_run, which only the service role can write);
//   - the FINALIZATION BOUNDARY is proven from the database, not from a marker: no recording lease for the owner and every
//     take terminal, identical on two reads a pause apart. A signal that arrives early, or is forged, meets an open take or
//     a moving state and is refused;
//   - only then the CLAIM: exactly one take, saved.
//
// Its limit (review): two stable looks prove the state at those looks, not that the browser has finished writing. A signal
// that comes early can see the one saved take and a write can still land afterwards. So a witness is EVIDENCE ONLY: it is
// sealed with `scope: 'evidence-only'` and `takeWitnessQualifies` is false for every input. Counting a leg on it needs a
// boundary this module does not have (a look taken after the browser is proven gone), and that is a separate, reviewed change.
//
// What it never does: write, close, settle or delete anything, or change the test's own cleanup. Every shortfall is
// `refused` with one fixed reason from WITNESS_REASONS; no reason, count or field is built from a row, an id, an address or
// an error message. It is evidence for the parent's verdict and cannot by itself turn a leg into a pass.
const fs = require('node:fs/promises');
const path = require('node:path');
const { enumerateUsers, exactEmailLookup } = require('./account-lookup.cjs');

const WITNESS_SCHEMA = 'nightly-ordinary-take-witness/v1';
const WITNESS_REASONS = Object.freeze(['one_saved_take', 'reservation_invalid', 'owner_unreadable', 'owner_missing', 'owner_ambiguous',
    'owner_not_run_owned', 'owner_reread_failed', 'owner_mismatch', 'owner_unbound', 'takes_unreadable', 'leases_unreadable',
    'writer_active', 'state_moved', 'no_take', 'several_takes', 'take_not_saved', 'deadline', 'handoff_invalid',
    'no_take_while_blocked', 'take_while_blocked']);
/** The reasons only a verified witness carries: a refusal naming one of them is malformed. */
const VERIFIED_REASONS = Object.freeze(['one_saved_take', 'no_take_while_blocked']);
const RUN_OWNED_PREFIX = 'rwt-journey-';
/** The legs with a reviewed witness, and the address label each leg's spec signs up with (prepareRunOwnedAccount). */
const WITNESS_LABELS = Object.freeze({ 'J4.a': 'save-retry-request-lost',
    'J7.b': 'adverse-download-fails', 'J7.c': 'adverse-offline-mid-download' });
/**
 * J7.b/c (Sam, 15 Dec): the legs whose spec also asks for the parent's look while the model download is still blocked, before
 * recovery may start: a server-side, run-owned zero (no take, no lease). Telemetry may corroborate the order; it cannot prove it.
 */
const BLOCKED_PHASE_LEGS = Object.freeze(['J7.b', 'J7.c']);
/** The handoff files in the parent's private directory. Both are empty: a name is the whole message. */
const READY_FILE = 'ready';
const WITNESSED_FILE = 'witnessed';
/**
 * The blocked-phase handoff (BLOCKED_PHASE_LEGS): the same protocol as `ready`/`witnessed`, under its own names, with one difference
 * (Sam, 15 Dec): the test may start recovery only on the parent's VERIFIED zero, so the parent answers `blocked-witnessed` only when
 * its look verified no take and no lease, and `blocked-refused` on every other result. Both answers are empty; neither carries a reason.
 */
const BLOCKED_FILE = 'blocked';
const BLOCKED_WITNESSED_FILE = 'blocked-witnessed';
const BLOCKED_REFUSED_FILE = 'blocked-refused';
const HANDOFF_POLL_MS = 250;
const BINDING_KEYS = Object.freeze(['repository', 'workflow', 'runId', 'runAttempt', 'role']);
const TERMINAL = new Set(['completed', 'failed']);
const SETTLE_PAUSE_MS = 3000;
const REQUEST_DEADLINE_MS = 10_000; // cleanup-plan CLEANUP_REQUEST_DEADLINE_S
const CEILING_MS = 35_000;          // below the test's own wait, so the parent can never outlast it
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STAMP = /^\d{13}$/;
const RUN_ID = /^[1-9]\d{0,19}$/;
const ATTEMPT = /^[1-9]\d{0,3}$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;
const WORKFLOW = /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/[\w.-]+\.ya?ml@refs\/[^\s]+$/;
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isRow = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const refused = (reason, takes = null, leases = null) => ({ witness: 'refused', reason, takes, leases });

/**
 * The one account this leg may create, fixed by the parent before the child runs: the leg's address label, the parent's own
 * 13-digit stamp, the run and the run's test domain, with the exact binding the service role will write. Null on any
 * malformed part, so a bad reservation can never widen into a pattern.
 */
function reservedOwner({ label, stamp, runId, attempt, domain, repository, workflow } = {}) {
    if (![label, stamp, runId, attempt, domain, repository, workflow].every((v) => typeof v === 'string')) return null;
    if (!LABEL.test(label) || !STAMP.test(stamp) || !RUN_ID.test(runId) || !ATTEMPT.test(attempt) || !DOMAIN.test(domain)
        || !REPOSITORY.test(repository) || !WORKFLOW.test(workflow)) return null;
    return Object.freeze({
        email: `${RUN_OWNED_PREFIX}${label}-${stamp}-${runId}@${domain}`,
        prefix: RUN_OWNED_PREFIX,
        binding: Object.freeze({ repository, workflow, runId, runAttempt: attempt, role: 'rwt-journey' }),
    });
}

function validReservation(reserved) {
    if (!isRow(reserved) || reserved.prefix !== RUN_OWNED_PREFIX || typeof reserved.email !== 'string') return false;
    const at = reserved.email.lastIndexOf('@');
    if (at < 1 || !reserved.email.startsWith(RUN_OWNED_PREFIX) || !DOMAIN.test(reserved.email.slice(at + 1))) return false;
    const b = reserved.binding;
    return isRow(b) && Object.keys(b).length === BINDING_KEYS.length && BINDING_KEYS.every((k) => typeof b[k] === 'string' && b[k] !== '')
        && RUN_ID.test(b.runId) && ATTEMPT.test(b.runAttempt) && b.role === 'rwt-journey'
        && reserved.email.slice(0, at).endsWith(`-${b.runId}`);
}

/** Exactly this binding: the five keys and no other, each equal. */
function sameBinding(found, binding) {
    return isRow(found) && Object.keys(found).length === BINDING_KEYS.length && BINDING_KEYS.every((k) => found[k] === binding[k]);
}

const DEADLINE = Symbol('deadline');
/** One request under its own deadline. A hung, thrown or late answer is the DEADLINE marker or null; never a partial read. */
async function bounded(fn, ms) {
    let timer;
    try {
        return await Promise.race([
            Promise.resolve().then(fn),
            new Promise((resolve) => { timer = setTimeout(() => resolve(DEADLINE), ms); }),
        ]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Read only. `{ witness: 'verified', reason: 'one_saved_take', takes: 1, leases: 0 }` when the reserved owner is exactly one
 * bound account, at rest, holding exactly one saved take; otherwise `{ witness: 'refused', reason, takes, leases }`.
 * `pause(ms)` waits between the two looks; `now()` and `ceilingMs` bound the whole witness.
 */
async function witnessOneSavedTake(o = {}) {
    const at = await readOwnerAtRest(o);
    if (at.witness === 'refused') return at;
    const { first, second, counts } = at;
    // The boundary: nothing may still be writing, and nothing may have moved.
    if (first.leases !== 0 || second.leases !== 0) return refused('writer_active', ...counts);
    if (first.takes.length !== second.takes.length || first.takes.some((t, i) => t !== second.takes[i])) return refused('state_moved', ...counts);
    if (!second.statuses.every((s) => TERMINAL.has(s))) return refused('writer_active', ...counts);

    // The claim.
    if (second.takes.length === 0) return refused('no_take', ...counts);
    if (second.takes.length > 1) return refused('several_takes', ...counts);
    if (second.statuses[0] !== 'completed') return refused('take_not_saved', ...counts);
    return { witness: 'verified', reason: 'one_saved_take', takes: 1, leases: 0 };
}

/**
 * J7.b/c blocked phase. Read only. `{ witness: 'verified', reason: 'no_take_while_blocked', takes: 0, leases: 0 }` when the
 * reserved owner is exactly one bound account holding no take and no recording lease on both looks, a pause apart; otherwise
 * refused. Pages are open by necessity here, so this proves only that nothing landed BEFORE recovery; a take that lands later
 * meets the final one-take look, which counts every row the owner has (several_takes → refused).
 */
async function witnessNoTakeWhileBlocked(o = {}) {
    const at = await readOwnerAtRest(o);
    if (at.witness === 'refused') return at;
    const { first, second, counts } = at;
    if (first.takes.length !== 0 || second.takes.length !== 0) return refused('take_while_blocked', ...counts);
    if (first.leases !== 0 || second.leases !== 0) return refused('writer_active', ...counts);
    return { witness: 'verified', reason: 'no_take_while_blocked', takes: 0, leases: 0 };
}

/** The reserved owner, found and re-read from the reservation alone, and two looks at its takes and leases a pause apart. */
async function readOwnerAtRest({ admin, reserved, pause, now = Date.now, requestDeadlineMs = REQUEST_DEADLINE_MS, ceilingMs = CEILING_MS } = {}) {
    if (!validReservation(reserved) || typeof pause !== 'function' || typeof admin?.from !== 'function'
        || typeof admin?.auth?.admin?.listUsers !== 'function' || typeof admin?.auth?.admin?.getUserById !== 'function') {
        return refused('reservation_invalid');
    }
    const started = now();
    // The whole witness ends within `ceilingMs` of its start, however slow a read is: a request is never started past the
    // ceiling, and one already in flight is cut at the ceiling, not at its own later deadline. The test waits longer than this
    // (rwtParentWitness.ts PARENT_WITNESS_POLL_MS), so the parent has always stopped before the test stops waiting.
    const left = () => ceilingMs - (now() - started);
    const late = () => left() <= 0;
    const call = (fn) => (late() ? Promise.resolve(DEADLINE) : bounded(fn, Math.min(requestDeadlineMs, left())));

    // 1. The owner, from the reservation alone.
    let timedOut = false;
    const enumeration = await enumerateUsers(async (paging) => {
        const r = await call(() => admin.auth.admin.listUsers(paging));
        if (r === DEADLINE) { timedOut = true; return null; }
        return r;
    });
    if (timedOut) return refused('deadline');
    const found = exactEmailLookup(enumeration, { email: reserved.email, runOwnedPrefix: reserved.prefix });
    if (found.lookup !== 'one') {
        return refused({ zero: 'owner_missing', ambiguous: 'owner_ambiguous', not_run_owned: 'owner_not_run_owned' }[found.lookup] ?? 'owner_unreadable');
    }
    if (!UUID.test(found.uid)) return refused('owner_unreadable');
    const reread = await call(() => admin.auth.admin.getUserById(found.uid));
    if (reread === DEADLINE) return refused('deadline');
    const user = reread?.data?.user;
    if (!reread || reread.error || !isRow(user)) return refused('owner_reread_failed');
    if (user.id !== found.uid || typeof user.email !== 'string' || user.email.toLowerCase() !== reserved.email.toLowerCase()) return refused('owner_mismatch');
    if (!sameBinding(user.app_metadata?.ct_run, reserved.binding)) return refused('owner_unbound');

    // 2. Two looks at the owner's takes and leases, a pause apart.
    const look = async () => {
        const takes = await call(() => admin.from('sessions').select('id,status').eq('user_id', found.uid));
        if (takes === DEADLINE) return { reason: 'deadline' };
        if (!takes || takes.error || !Array.isArray(takes.data)
            || !takes.data.every((r) => isRow(r) && typeof r.id === 'string' && UUID.test(r.id) && typeof r.status === 'string')) return { reason: 'takes_unreadable' };
        const leases = await call(() => admin.from('active_recording_lease').select('lease_id').eq('user_id', found.uid));
        if (leases === DEADLINE) return { reason: 'deadline' };
        if (!leases || leases.error || !Array.isArray(leases.data) || !leases.data.every(isRow)) return { reason: 'leases_unreadable' };
        return { takes: takes.data.map((r) => `${r.id}:${r.status}`).sort(), statuses: takes.data.map((r) => r.status), leases: leases.data.length };
    };
    const first = await look();
    if (first.reason) return refused(first.reason);
    if (left() <= SETTLE_PAUSE_MS) return refused('deadline');
    try { await pause(SETTLE_PAUSE_MS); } catch { return refused('deadline'); }
    const second = await look();
    if (second.reason) return refused(second.reason);
    return { witness: 'read', first, second, counts: [second.takes.length, second.leases] };
}

/**
 * The witness as the parent carries it: bound to the dispatch, run, attempt and build, with the state and one fixed reason and
 * nothing else. No result at all is `absent` (no handoff). A result that is not exactly a well-formed one is `refused`, so a
 * forged or malformed value can never read as verified or carry text. Null when the identity itself is unusable.
 */
function sealTakeWitness(identity, result, claim = 'one_saved_take') {
    const takes = { one_saved_take: 1, no_take_while_blocked: 0 }[claim];
    if (takes === undefined || (claim === 'no_take_while_blocked' && !BLOCKED_PHASE_LEGS.includes(identity?.dispatchId))) return null;
    if (!isRow(identity) || !Object.hasOwn(WITNESS_LABELS, identity.dispatchId ?? '') || typeof identity.runId !== 'string' || !RUN_ID.test(identity.runId)
        || !Number.isInteger(identity.attempt) || identity.attempt < 1 || !SHA.test(identity.servedSha ?? '') || !SHA.test(identity.sourceSha ?? '')) return null;
    const base = { schema: WITNESS_SCHEMA, dispatchId: identity.dispatchId, runId: identity.runId, attempt: identity.attempt,
        servedSha: identity.servedSha, sourceSha: identity.sourceSha, scope: 'evidence-only' };
    if (result === null || result === undefined) return Object.freeze({ ...base, witness: 'absent', reason: 'no_handoff' });
    const verified = isRow(result) && result.witness === 'verified' && result.reason === claim && result.takes === takes && result.leases === 0;
    const refusal = isRow(result) && result.witness === 'refused' && !VERIFIED_REASONS.includes(result.reason) && WITNESS_REASONS.includes(result.reason);
    if (verified) return Object.freeze({ ...base, witness: 'verified', reason: claim });
    if (refusal) return Object.freeze({ ...base, witness: 'refused', reason: result.reason });
    return Object.freeze({ ...base, witness: 'refused', reason: 'reservation_invalid' });
}

/**
 * The parent's side of the handoff. The test, with every page it owns already closed and before it deletes its account,
 * creates the empty file `ready` in `dir` and waits a bounded time for `witnessed`. This polls for `ready` until `done()`
 * says the browser process has ended; on `ready` it runs `witness()` once and then creates `witnessed`, whatever the result.
 *
 * Returns the witness result, or null when the browser ended with no `ready` (no handoff). `ready` is written by the test,
 * so it is a request and never evidence: a `ready` that is not an empty regular file is `handoff_invalid`, and one that
 * comes early is exactly the case the evidence-only scope exists for. Nothing here can delay or change the test's cleanup:
 * the test's wait is its own bounded step, and this never signals anything but "the parent has looked".
 */
async function watchTakeHandoff({ dir, witness, done, wait, pollMs = HANDOFF_POLL_MS, files = { ready: READY_FILE, witnessed: WITNESSED_FILE } } = {}) {
    const known = [[READY_FILE, WITNESSED_FILE], [BLOCKED_FILE, BLOCKED_WITNESSED_FILE]];
    if (!known.some(([r, w]) => files?.ready === r && files?.witnessed === w)) return refused('handoff_invalid');
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || typeof witness !== 'function' || typeof done !== 'function' || typeof wait !== 'function') {
        return refused('handoff_invalid');
    }
    // The final handoff only ever says "the parent has looked". The blocked one also says whether the zero was verified.
    const gated = files.ready === BLOCKED_FILE;
    const release = async (result) => {
        const answer = gated && result?.witness !== 'verified' ? BLOCKED_REFUSED_FILE : files.witnessed;
        try { await fs.writeFile(path.join(dir, answer), '', { flag: 'wx', mode: 0o600 }); } catch { /* the test's wait is bounded */ }
    };
    for (;;) {
        let stat = null;
        try { stat = await fs.lstat(path.join(dir, files.ready)); } catch (e) { if (e?.code !== 'ENOENT') { await release(null); return refused('handoff_invalid'); } }
        if (stat) {
            if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0) { await release(null); return refused('handoff_invalid'); }
            let result;
            try { result = await witness(); } catch { result = refused('deadline'); }
            await release(result);
            return result;
        }
        if (done()) return null;
        try { await wait(pollMs); } catch { return null; }
    }
}

/**
 * Whether a witness may count a leg as passed. Never, in this module: see the limit above. It takes the witness so that the one
 * place a later, reviewed change would have to edit is here, and so a caller cannot decide it locally.
 */
function takeWitnessQualifies(_witness) {
    return false;
}

module.exports = { BLOCKED_FILE, BLOCKED_PHASE_LEGS, BLOCKED_REFUSED_FILE, BLOCKED_WITNESSED_FILE, CEILING_MS, HANDOFF_POLL_MS, READY_FILE, REQUEST_DEADLINE_MS,
    SETTLE_PAUSE_MS, WITNESSED_FILE, WITNESS_LABELS, WITNESS_REASONS, WITNESS_SCHEMA,
    reservedOwner, sealTakeWitness, takeWitnessQualifies, watchTakeHandoff, witnessNoTakeWhileBlocked, witnessOneSavedTake };
