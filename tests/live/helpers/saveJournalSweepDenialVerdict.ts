// Pure (one pure relative import): when the run-wide SWEEP's own delete of a re-keyed id is refused with 42501, may that refusal
// be accepted?
//
// THE COLLISION (three legs of one run; set-race-fix README "Open for PM", reproduced on the real SQL). Leg B's sweep
// (runOwnedCleanup.ts `finishRunSaveJournalCleanups`, migration 20261119200000 `resume_run_account_save_journal_cleanups_v1`)
// re-keys a leftover claim of the run (leg A died after its Auth deletion). Before B deletes it, leg C's whole teardown runs and
// C's sweep re-keys the same claim again and finishes it. B's delete then presents a secret the claim no longer has: 42501. B's
// cleanup failed closed after its own verdict line, although nothing was left.
//
// REVIEW RULING (option A, narrowly). The authority is the SUCCESSFUL resume answer of this sweep, for this exact run and attempt:
// not the sweeping leg's own account, and no invented leg binding. A 42501 is accepted ONLY for an id that answer returned
// exactly once, when
//   - the secret this delete actually presented is the one this sweep presented to that resume call (CB, PM: its SHA-256,
//     `presentedClaimId`, equals the answer's `claimId`; the wiring checks it BEFORE any delete call, and this verdict again);
//   - that id's Auth deletion is confirmed (a not-found re-read of exactly that id, after the answer);
//   - its residue is a counted zero (every uid-keyed relational readback of that id, after the answer and before the denial);
//   - a fresh counted journal readback of exactly that id, bound to the same run, is exactly zero and was taken AFTER the denial.
// A foreign, missing or duplicate id, another run or attempt, a presented secret of another claim, a nonzero journal or residue,
// or any other error code is FAIL;
// anything missing, unreadable, uncounted or out of order is HOLD. HOLD and FAIL leave the sweep failed closed exactly as before.
//
// What PASS does NOT prove: which sweep (if any) finished the claim, or that the claim row is gone. It accepts the denial on a
// proven scope and a zero readback. A zero journal is also what a sibling leaves when it re-keys and crashes before its delete.
// The final exact-run inventory (list_unfinished_account_save_journal_cleanup_runs_v1 via readSaveJournalInventory; the nightly
// run inventory's journal source and the leg recovery) still counts that row, so it decides whether a claim is outstanding.
//
// Content-free: reasons are closed codes; nothing here is logged, and no uid, address or secret ever leaves the caller.
import { canonicalRunKey, SAVE_JOURNAL_SWEEP_DENIAL_CODE, type FreshJournalReadback, type JournalDeleteDenial } from './saveJournalDenialVerdict';

/**
 * The sweep's own successful resume answer: the binding it presented, every id it re-keyed, when the answer came back, and the
 * claim it re-keyed them to (`claimId`: the SHA-256 of the secret it presented to that resume call; in memory only).
 */
export interface SweepResumeAuthority { binding: object; ids: unknown; answeredAt: number; claimId: unknown }
/** The id this per-id delete was for, under the binding the sweep runs with. */
export interface SweepDeleteTarget { binding: object; ownerId: string }
/** A not-found Auth re-read of exactly that id. */
export interface SweptOwnerDeletion { ownerId: string; provenAt: number }
/** The uid-keyed relational residue readback of that id (a counted zero, or the first non-zero count). */
export interface SweptOwnerResidueRead { ownerId: string; count: unknown; readAt: number }

export type SweepDenialFail = 'not_sweep_denial' | 'wrong_run' | 'wrong_attempt' | 'foreign_id' | 'duplicate_id' | 'wrong_claim' | 'wrong_owner'
    | 'residue_present' | 'journal_nonzero';
export type SweepDenialHold = 'authority_missing' | 'authority_malformed' | 'target_missing' | 'denial_time_unknown'
    | 'authority_time_unknown' | 'authority_claim_missing' | 'claim_digest_unknown' | 'deletion_unproven' | 'deletion_stale' | 'residue_unread' | 'residue_uncounted' | 'residue_stale'
    | 'readback_missing' | 'readback_unreadable' | 'readback_uncounted' | 'readback_stale';
export type SweepDenialVerdict =
    | { verdict: 'PASS'; reason: 'accepted_proven_scope_zero_readback' }
    | { verdict: 'HOLD'; reason: SweepDenialHold }
    | { verdict: 'FAIL'; reason: SweepDenialFail };

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const counted = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const instant = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const plain = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Same run, attempt aside? Then the bindings differ only by attempt: a retry's sweep, never this one's. */
function scopeOf(a: object, b: object): 'same' | 'wrong_attempt' | 'wrong_run' {
    if (canonicalRunKey(a) === canonicalRunKey(b)) return 'same';
    const withoutAttempt = (x: object) => canonicalRunKey(Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'runAttempt')));
    return withoutAttempt(a) === withoutAttempt(b) ? 'wrong_attempt' : 'wrong_run';
}

/**
 * Pure verdict on a 42501 from the sweep's own delete of one re-keyed id. Every FAIL condition is checked before any HOLD
 * condition, so a wrong-scope, foreign or nonzero answer is never softened to HOLD by something else being missing.
 */
export function sweepDenialSettledVerdict(input: {
    denial: JournalDeleteDenial | null;
    authority: SweepResumeAuthority | null;
    target: SweepDeleteTarget | null;
    deletion: SweptOwnerDeletion | null;
    residue: SweptOwnerResidueRead | null;
    readback: FreshJournalReadback | null;
    /** The SHA-256 of the secret the refused delete actually presented (null or absent when it could not be computed). */
    presentedClaimId: unknown;
}): SweepDenialVerdict {
    const { denial, authority, target, deletion, residue, readback, presentedClaimId } = input;
    const fail = (reason: SweepDenialFail): SweepDenialVerdict => ({ verdict: 'FAIL', reason });
    const hold = (reason: SweepDenialHold): SweepDenialVerdict => ({ verdict: 'HOLD', reason });

    // ── FAIL: never success, whatever else is present ────────────────────────────────────────────────────────────────
    if (!denial || denial.code !== SAVE_JOURNAL_SWEEP_DENIAL_CODE) return fail('not_sweep_denial');
    if (!authority || !plain(authority.binding) || canonicalRunKey(authority.binding) === canonicalRunKey({})) return hold('authority_missing');
    if (!target || !plain(target.binding) || !text(target.ownerId)) return hold('target_missing');
    // The authority is this sweep's answer for THIS run and attempt; the readback is bound to the same.
    const scope = scopeOf(authority.binding, target.binding);
    if (scope !== 'same') return fail(scope);
    if (readback?.status === 'read' && readback.run !== canonicalRunKey(authority.binding)) return fail('wrong_run');
    if (!Array.isArray(authority.ids) || !authority.ids.every(text)) return hold('authority_malformed');
    const times = authority.ids.filter((id) => id === target.ownerId).length;
    if (times === 0) return fail('foreign_id');
    if (times > 1) return fail('duplicate_id');
    // The delete presented the secret this sweep's resume call re-keyed the claim to, or nothing it may settle.
    if (text(authority.claimId) && text(presentedClaimId) && presentedClaimId !== authority.claimId) return fail('wrong_claim');
    for (const r of [deletion, residue, readback?.status === 'read' ? readback : null]) {
        if (r && r.ownerId !== target.ownerId) return fail('wrong_owner');
    }
    if (residue && counted(residue.count) && residue.count > 0) return fail('residue_present');
    if (readback?.status === 'read' && counted(readback.count) && readback.count > 0) return fail('journal_nonzero');

    // ── HOLD: not proven (missing, unreadable, uncounted or out of order) ────────────────────────────────────────────
    if (!instant(denial.at)) return hold('denial_time_unknown');
    if (!instant(authority.answeredAt) || authority.answeredAt > denial.at) return hold('authority_time_unknown');
    if (!text(authority.claimId)) return hold('authority_claim_missing');
    if (!text(presentedClaimId)) return hold('claim_digest_unknown');
    if (!deletion) return hold('deletion_unproven');
    if (!instant(deletion.provenAt) || deletion.provenAt < authority.answeredAt) return hold('deletion_stale');
    if (!residue) return hold('residue_unread');
    if (!counted(residue.count)) return hold('residue_uncounted');
    if (!instant(residue.readAt) || residue.readAt < authority.answeredAt || residue.readAt > denial.at) return hold('residue_stale');
    if (!readback) return hold('readback_missing');
    if (readback.status !== 'read') return hold('readback_unreadable');
    if (!counted(readback.count)) return hold('readback_uncounted');
    if (!instant(readback.readAt) || readback.readAt <= denial.at) return hold('readback_stale');

    return { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' };
}
