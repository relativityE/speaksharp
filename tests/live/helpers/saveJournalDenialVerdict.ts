// Pure (no imports): when a leg's OWN save-journal delete is refused with 42501, may that refusal be accepted?
//
// THE RACE (w7-time, nightly audit Dec 23 §1b). Every leg of one nightly run shares one run binding, and every leg's teardown
// ends with a run-wide sweep (runOwnedCleanup.ts `finishRunSaveJournalCleanups`, migration 20261119200000
// `resume_run_account_save_journal_cleanups_v1`) that re-keys and finishes EVERY claim of that binding whose account is gone.
// When leg B sweeps while leg A is between its own Auth deletion and its own journal delete, B re-keys A's claim and finishes
// A's journal; A's delete then presents a secret the claim no longer has and the database answers 42501. Nothing is lost, but
// A's cleanup failed closed and stopped A's lane and J6.
//
// REVIEW RULING (option 1, narrowly). A 42501 is never success by itself. It is accepted ONLY when all of these hold:
//   - the secret this delete actually presented is the claim this proof names (CB, PM: its SHA-256, `presentedClaimId`, equals
//     the scope's claim id; the wiring checks it BEFORE any delete call, and this verdict checks it again);
//   - this exact run, leg, owner and claim's deletion is already proven (the Auth not-found re-read of THIS cleanup);
//   - no residue (every relational readback of THIS owner returned a counted zero, after the deletion, before the denial);
//   - a fresh, independently bound journal readback for that exact owner returns exactly zero, taken AFTER the denial.
// Anything missing, unreadable or stale is HOLD; wrong scope (run, leg, owner, claim, or a presented secret of another claim),
// residue present, a nonzero journal, an unbound or recovery claim (no sibling sweep can re-key it) or any other error code is
// FAIL. HOLD and FAIL both leave the leg's cleanup failed closed exactly as today; only PASS lets the cleanup go on to its
// verdict line.
//
// What PASS does NOT prove: which sweep (if any) finished the claim, or that the claim row is gone. It accepts the denial on a
// proven scope and a zero readback; the final exact-run inventory (list_unfinished_account_save_journal_cleanup_runs_v1 via
// readSaveJournalInventory) still decides whether any claim of the run is outstanding.
//
// Content-free: reasons are closed codes; nothing here is logged, and no uid, address or secret ever leaves the caller.

/** The only refusal a sibling sweep of the same run can cause: the claim's secret was replaced (or the finished claim dropped). */
export const SAVE_JOURNAL_SWEEP_DENIAL_CODE = '42501';

/** Who a journal delete was for. `run` is the canonical run binding ('' when the claim is unbound or a recovery's). */
export interface JournalDenialScope { run: string; leg: string; ownerId: string; claimId: string }
/** This cleanup's own proof that the account is gone (taken right after the Auth not-found re-read). */
export interface ProvenJournalOwnerDeletion extends JournalDenialScope { provenAt: number }
/** This cleanup's own relational residue readback of the deleted owner (all counted zeros, or the first non-zero count). */
export interface JournalOwnerResidueRead { run: string; leg: string; ownerId: string; count: unknown; readAt: number }
/** The independent journal count for exactly one owner (service_role `count_account_save_journal_v1`), read after the denial. */
export type FreshJournalReadback =
    | { status: 'read'; run: string; ownerId: string; count: unknown; readAt: number }
    | { status: 'unreadable' };
/** The refused delete: its error code and when the refusal came back. */
export interface JournalDeleteDenial { code: unknown; at: number }

export type JournalDenialFail = 'not_sweep_denial' | 'no_sibling_sweep_scope' | 'wrong_run' | 'wrong_leg' | 'wrong_owner' | 'wrong_claim'
    | 'residue_present' | 'journal_nonzero';
export type JournalDenialHold = 'scope_missing' | 'denial_time_unknown' | 'claim_digest_unknown' | 'deletion_unproven' | 'deletion_after_denial' | 'residue_unread'
    | 'residue_uncounted' | 'residue_stale' | 'readback_missing' | 'readback_unreadable' | 'readback_uncounted' | 'readback_stale';
export type JournalDenialVerdict =
    | { verdict: 'PASS'; reason: 'accepted_proven_scope_zero_readback' }
    | { verdict: 'HOLD'; reason: JournalDenialHold }
    | { verdict: 'FAIL'; reason: JournalDenialFail };

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const counted = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const instant = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Pure verdict on a 42501 from this leg's own save-journal delete. Every FAIL condition is checked before any HOLD condition, so
 * a wrong-scope or nonzero answer is never softened to HOLD by something else being missing.
 */
export function journalDenialSettledVerdict(input: {
    denial: JournalDeleteDenial | null;
    expected: JournalDenialScope | null;
    deletion: ProvenJournalOwnerDeletion | null;
    residue: JournalOwnerResidueRead | null;
    readback: FreshJournalReadback | null;
    /** The SHA-256 of the secret the refused delete actually presented (null or absent when it could not be computed). */
    presentedClaimId: unknown;
}): JournalDenialVerdict {
    const { denial, expected, deletion, residue, readback, presentedClaimId } = input;
    const fail = (reason: JournalDenialFail): JournalDenialVerdict => ({ verdict: 'FAIL', reason });
    const hold = (reason: JournalDenialHold): JournalDenialVerdict => ({ verdict: 'HOLD', reason });

    // ── FAIL: never success, whatever else is present ────────────────────────────────────────────────────────────────
    if (!denial || denial.code !== SAVE_JOURNAL_SWEEP_DENIAL_CODE) return fail('not_sweep_denial');
    if (!expected || !text(expected.leg) || !text(expected.ownerId) || !text(expected.claimId) || typeof expected.run !== 'string') {
        return hold('scope_missing');
    }
    // Only a sweep of the same BOUND run can re-key a claim without this leg's secret; an unbound or recovery claim cannot be.
    if (!text(expected.run)) return fail('no_sibling_sweep_scope');
    const scoped = [deletion, residue, readback?.status === 'read' ? readback : null]
        .filter((r): r is NonNullable<typeof r> => r !== null && r !== undefined);
    for (const r of scoped) if (r.run !== expected.run) return fail('wrong_run');
    for (const r of [deletion, residue]) if (r && r.leg !== expected.leg) return fail('wrong_leg');
    for (const r of scoped) if (r.ownerId !== expected.ownerId) return fail('wrong_owner');
    if (deletion && deletion.claimId !== expected.claimId) return fail('wrong_claim');
    if (text(presentedClaimId) && presentedClaimId !== expected.claimId) return fail('wrong_claim');
    if (residue && counted(residue.count) && residue.count > 0) return fail('residue_present');
    if (readback?.status === 'read' && counted(readback.count) && readback.count > 0) return fail('journal_nonzero');

    // ── HOLD: not proven (missing, unreadable, uncounted or out of order) ────────────────────────────────────────────
    if (!instant(denial.at)) return hold('denial_time_unknown');
    if (!text(presentedClaimId)) return hold('claim_digest_unknown');
    if (!deletion) return hold('deletion_unproven');
    if (!instant(deletion.provenAt) || deletion.provenAt > denial.at) return hold('deletion_after_denial');
    if (!residue) return hold('residue_unread');
    if (!counted(residue.count)) return hold('residue_uncounted');
    if (!instant(residue.readAt) || residue.readAt < deletion.provenAt || residue.readAt > denial.at) return hold('residue_stale');
    if (!readback) return hold('readback_missing');
    if (readback.status !== 'read') return hold('readback_unreadable');
    if (!counted(readback.count)) return hold('readback_uncounted');
    if (!instant(readback.readAt) || readback.readAt <= denial.at) return hold('readback_stale');

    return { verdict: 'PASS', reason: 'accepted_proven_scope_zero_readback' };
}

/** The run binding as one canonical string (sorted keys), so two equal bindings always compare equal. '' for none. */
export function canonicalRunKey(binding: object | null | undefined): string {
    if (!binding) return '';
    const b = binding as Readonly<Record<string, unknown>>;
    return JSON.stringify(Object.keys(b).sort().map((k) => [k, b[k]]));
}
