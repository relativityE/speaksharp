// Run-owned account cleanup for LIVE production proofs — extracted verbatim from the #1089 Private
// recording proof so every live proof shares ONE implementation.
//
// WHY EXTRACTED. This is the guarantee that a production proof leaves zero residue in a real customer
// database. Two copies of it would be two things to keep correct, and the second copy to drift would
// silently start orphaning real rows in production. A residue guarantee is exactly the kind of code
// that must not be duplicated.
//
// The ordering here is load-bearing and is preserved exactly:
//   1. Recover the UID if in-page capture missed it — never return silently after a signup that may
//      have created an account.
//   2. Cross-check UID -> email and refuse to delete anything that is not run-owned.
//   3. Clear every NON-CASCADING table BY user_id FIRST, while the column still holds it (see
//      PRE_DELETE_TABLES): a SET NULL FK survives `deleteUser()` as residue because the delete only
//      nulls the column.
//   4. Delete the auth user.
//   5. Prove deletion — ONLY an expected not-found re-fetch is proof. Any other error (network, auth,
//      rate limit) is NOT proof of deletion and must fail closed.
//   6. Assert ZERO rows across every run-owned cascade surface, then `trial_entitlements` by EMAIL
//      (keying on user_id there would read a false clean after step 4 nulled it).
//
// `user_issue_reports` is deliberately NOT deleted: its user_id FK is ON DELETE SET NULL BY DESIGN
// because the product intentionally retains "Report issue" feedback after account deletion. That is a
// feature, not residue, and scrubbing it would risk erasing real user feedback.
import { appendFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import { isNotFoundError, pollForRecoveryUid } from './proofAuthority';
import { currentRunBinding, sameRunBinding, type RunBinding } from './runBinding';
import { isNightlyRecoveryBinding, nightlyAttemptIsTerminal } from '../../../tools/cloud-test/nightly/nightly-recovery-readback.cjs';
import { J1AB_RECOVERY_TARGET, legAccountDigest } from '../../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import {
    canonicalRunKey, journalDenialSettledVerdict, SAVE_JOURNAL_SWEEP_DENIAL_CODE, type FreshJournalReadback, type JournalDenialScope,
    type JournalOwnerResidueRead, type ProvenJournalOwnerDeletion,
} from './saveJournalDenialVerdict';
import { sweepDenialSettledVerdict, type SweptOwnerDeletion } from './saveJournalSweepDenialVerdict';
import { authUserGoneVerdict } from './authDeletionRead';

/**
 * Write a MACHINE-READABLE cleanup verdict for the workflow's final `if: always()` step.
 *
 * "No second Playwright hook error" is not closure evidence — absence of a complaint is not proof of
 * deletion, and on a FAILED proof that is precisely when an operator needs to know whether a real
 * account was left behind. The verdict is written only after auth deletion AND every residue readback
 * have succeeded, so its presence means something specific. Content-free by construction: a fixed
 * token and counts, never a uid, email, session id, or row.
 */
function writeCleanupVerdict(verdict: 'cleanup_verified' | 'cleanup_not_required', tablesVerified: number): void {
    const target = process.env.PROOF_CLEANUP_VERDICT_FILE;
    const line = `${verdict} residue=0 tables_verified=${tablesVerified}`;
    console.log(`RUN_OWNED_CLEANUP ${line}`);
    if (!target) return;
    try { appendFileSync(target, `${line}\n`); } catch { /* the workflow fails closed on a missing verdict */ }
}

/** Minimal shape of the supabase-js admin client this cleanup needs. */
type AdminClient = {
    auth: {
        admin: {
            // `code` is read (never `message`) so a failure cannot echo a provider string into a
            // public log; the declared type must therefore carry it.
            listUsers: (args: { page: number; perPage: number }) => Promise<{ data: { users?: Array<{ id?: string; email?: string | null }> } | null; error: { code?: string; message: string } | null }>;
            getUserById: (uid: string) => Promise<{ data: { user?: { email?: string | null } | null } | null; error: ({ status?: number; code?: string; message: string }) | null }>;
            deleteUser: (uid: string) => Promise<{ error: { message: string } | null }>;
        };
    };
    from: (table: string) => {
        delete: () => { eq: (column: string, value: unknown) => Promise<{ error: { message: string } | null }> };
        select: (columns: string, options?: { count?: string; head?: boolean }) => { eq: (column: string, value: unknown) => Promise<{ data?: unknown; count: number | null; error: { message: string } | null }> };
        // Only the take settlement below uses it (sessions.status -> 'failed'); optional so older fakes still type-check.
        update?: (values: Record<string, unknown>) => UpdateFilter;
    };
    // The save-journal step below (service_role-only functions; the table itself is not readable). Optional so callers'
    // older fakes still type-check; a client without it fails that step closed.
    rpc?: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
};

/** A supabase-js filter chain: every `.eq()` narrows it; `.select()` returns the changed rows, and awaiting it runs the write. */
type UpdateFilter = { eq: (column: string, value: unknown) => UpdateFilter; is?: (column: string, value: null) => UpdateFilter; select: (columns: string) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/**
 * COMPLETE `auth.users` FK INVENTORY (derived from the migration history, not assumed).
 *
 * Every foreign key to `auth.users(id)` is ON DELETE CASCADE except two:
 *   - `trial_entitlements.user_id` — SET NULL. `deleteUser()` only nulls the column, so the row would
 *     survive as residue. It MUST be deleted by user_id first, while the column still holds it.
 *   - `user_issue_reports.user_id` — SET NULL BY DESIGN. The product intentionally RETAINS "Report
 *     issue" feedback after account deletion (row survives, unlinked). That is a feature, not residue;
 *     scrubbing it would risk erasing real user feedback. This proof files none anyway.
 *
 * `usage_checkpoints.user_id` deserves a note because it is the known trap: it was originally declared
 * `REFERENCES auth.users(id)` with NO on-delete clause — NO ACTION/RESTRICT — which once blocked a
 * delete and left a partially-removed account. Migration 20260625120000 changed it to CASCADE. It
 * therefore needs no pre-delete, but it IS residue-checked below so a regression that reverted that
 * migration would fail this proof rather than silently orphan rows again.
 */
export const RESIDUE_CHECKS: ReadonlyArray<{ table: string; column: string }> = Object.freeze([
    { table: 'sessions', column: 'user_id' },
    { table: 'user_profiles', column: 'id' },                       // PK = auth user id
    { table: 'user_goals', column: 'user_id' },
    // Renamed from custom_vocabulary in 20260103170500; querying the old name errors and fails every cleanup closed.
    { table: 'user_filler_words', column: 'user_id' },
    { table: 'usage_checkpoints', column: 'user_id' },              // CASCADE since 20260625120000
    { table: 'active_recording_lease', column: 'user_id' },
    { table: 'session_attribution_authority', column: 'user_id' },
    { table: 'session_attribution_challenge', column: 'user_id' },
    { table: 'session_attribution_unattributed', column: 'user_id' },
    // Progress surfaces a completed session can produce.
    { table: 'session_progress_evaluations', column: 'user_id' },
    { table: 'progress_recommendations', column: 'user_id' },
    { table: 'progress_recommendation_attempts', column: 'user_id' },
    // Coaching and Focus Points surfaces the RWT journey suites produce (all ON DELETE CASCADE; residue-checked so
    // a regression that dropped a cascade fails the proof instead of orphaning rows).
    { table: 'ai_suggestion_authority_receipts', column: 'user_id' },
    { table: 'objective_project', column: 'user_id' },
    { table: 'objective_brief', column: 'user_id' },
    { table: 'objective_brief_point', column: 'user_id' },
    { table: 'objective_session', column: 'user_id' },
    { table: 'objective_source_recording', column: 'user_id' },
    { table: 'objective_evidence', column: 'user_id' },
    // #1532 Codex P2 r4122079960: a saved Focus take also inserts an action (objective_finalize_evidence_v1).
    { table: 'objective_action', column: 'user_id' },
    // #1532 Codex P2 r4127146515 — newest-one transcript retention (20260908120000), both ON DELETE CASCADE:
    // every transcript-bearing save arms retention for the account (arm_transcript_retention_for_save) …
    { table: 'transcript_retention_arming', column: 'user_id' },
    // … and a later saved take tombstones the earlier take's transcript, so this row carries transcript text.
    { table: 'transcript_retention_tombstones', column: 'user_id' },
    // #1835 Practice privacy choice (Sam, Nov 20): one row per account, ON DELETE CASCADE from auth.users. Every consent-gated
    // journey's account records one, so a regression that dropped the cascade would leave a privacy choice behind unseen.
    { table: 'practice_privacy_choices', column: 'user_id' },
]);

/**
 * Tables whose user_id FK is NOT `ON DELETE CASCADE` and must be cleared BEFORE the auth user is
 * deleted. `user_issue_reports` is deliberately excluded — see the inventory above.
 */
export const PRE_DELETE_TABLES: ReadonlyArray<string> = Object.freeze(['trial_entitlements']);

/**
 * #1643 SAVE JOURNAL (PO 2026-11-19: "make sure save records are deleted"). `account_save_obligations` has no foreign key to
 * auth.users, so its `completed` rows SURVIVE `deleteUser()`; only the product's own closure completion removes them, and
 * service_role cannot read or write the table. Migration 20261119200000 adds six service_role-only functions:
 *  - a CLAIM, made while the account still exists: the database checks the address is run-owned and that the run presents
 *    exactly the binding the service role wrote on the account (none for an unbound account), then keeps that ownership
 *    and the SHA-256 of a one-time secret only this cleanup holds. It outlives the account (Sam, #1906 review);
 *  - a DELETE of a DELETED account's completed rows, refused unless the same secret is presented (so a run naming another
 *    run's account is refused), while the account exists, while any row is unsettled, or while a product closure
 *    completion is processing; it returns what remains and drops the claim once nothing does;
 *  - a RESUME (Sam, #1906 review: "a run using this new code must still be able to finish its own cleanup after Auth deletion
 *    and a restart"): the secret lives only in the cleanup that made it, so a crash after the Auth deletion loses it. Once the
 *    account is gone, the same run replaces the secret of the existing claim, and the database allows it only for exactly the
 *    run binding and address the claim was made with (never an unbound claim);
 *  - a RESUME BY RUN (Sam, #1906 review: "the actual restarted runner still has to prove it can find that account after
 *    deletion"): a restarted process no longer knows the deleted account's id, only its run binding (from its environment). The
 *    database hands every claim made with exactly that binding whose account is gone a fresh secret and returns their ids;
 *  - a LISTING of the run bindings (never ids) that still have such claims, for the governed interrupted-run recovery;
 *  - an independent read-only count.
 */
export const SAVE_JOURNAL_TABLE = 'account_save_obligations';
export const SAVE_JOURNAL_CLAIM_FN = 'claim_account_save_journal_cleanup_v1';
export const SAVE_JOURNAL_RESUME_FN = 'resume_account_save_journal_cleanup_v1';
export const SAVE_JOURNAL_DELETE_FN = 'delete_deleted_account_save_journal_v1';
export const SAVE_JOURNAL_COUNT_FN = 'count_account_save_journal_v1';
export const SAVE_JOURNAL_RUN_RESUME_FN = 'resume_run_account_save_journal_cleanups_v1';
export const SAVE_JOURNAL_RUNS_FN = 'list_unfinished_account_save_journal_cleanup_runs_v1';

/** A fresh one-time cleanup secret (64 lowercase hex). Held only in memory for one cleanup; never logged or stored. */
export function newSaveJournalSecret(): string { return randomBytes(32).toString('hex'); }

/**
 * Claim the account's save journal for THIS run while the account still exists. `binding` is the run binding this run
 * proved against the account (`null` for an unbound account). Fail-closed: a missing rpc or any error throws, and the
 * caller then deletes nothing. Reason codes only; never the uid, the secret or provider text.
 */
export async function claimSaveJournalCleanup(admin: Pick<AdminClient, 'rpc'>, uid: string, binding: RunBinding | null, secret: string): Promise<void> {
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} claim failed (fail closed): no rpc`);
    const { error } = await admin.rpc(SAVE_JOURNAL_CLAIM_FN, { p_user_id: uid, p_run_binding: binding ? { ...binding } : null, p_token: secret });
    if (error) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} claim failed (fail closed): ${error.code ?? 'unknown'}`);
}

/**
 * After a restart, for an account Auth ALREADY deleted: hand the existing claim a fresh secret, on the proof the claim recorded
 * (this run's exact binding and the account's address). Returns 'resumed', or 'no_claim' when the database holds no claim for the
 * account (the earlier cleanup already finished the journal, or never claimed it): then nothing may be deleted and only a
 * zero readback can pass. Fail-closed: a missing rpc or any other error (another run's account, a live account, an unbound
 * claim, no migration) throws. Reason codes only; never the uid, the address, the secret or provider text.
 */
export async function resumeSaveJournalCleanup(admin: Pick<AdminClient, 'rpc'>, uid: string, email: string, binding: RunBinding | null,
    secret: string): Promise<'resumed' | 'no_claim'> {
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} resume failed (fail closed): no rpc`);
    const { error } = await admin.rpc(SAVE_JOURNAL_RESUME_FN, { p_user_id: uid, p_email: email.toLowerCase(),
        p_run_binding: binding ? { ...binding } : null, p_token: secret });
    if (error?.code === 'P0002') return 'no_claim';
    if (error) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} resume failed (fail closed): ${error.code ?? 'unknown'}`);
    return 'resumed';
}

/** The zero readback alone: what a restart proves when no claim is left (it deletes nothing). Fail-closed like the delete. */
export async function readbackSaveJournalZero(admin: Pick<AdminClient, 'rpc'>, uid: string): Promise<void> {
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup residue query on ${SAVE_JOURNAL_TABLE} failed (fail closed): no rpc`);
    const { data, error } = await admin.rpc(SAVE_JOURNAL_COUNT_FN, { p_user_id: uid });
    if (error) throw new Error(`cleanup residue query on ${SAVE_JOURNAL_TABLE} failed (fail closed): ${error.code ?? 'unknown'}`);
    requireZeroResidue(data, SAVE_JOURNAL_TABLE);
}

/**
 * Remove the deleted account's save-journal rows and prove zero remain, through both the delete's own remainder and a separate
 * readback. Call ONLY after the Auth deletion is proven, with the secret this cleanup claimed the account with. Fail-closed: a
 * missing rpc, any error (including a database without the migration, or a foreign or missing claim) or any non-zero /
 * uncounted answer throws. Reason codes only; never the uid, the secret or provider text.
 */
export async function clearDeletedAccountSaveJournal(admin: Pick<AdminClient, 'rpc'>, uid: string, secret: string): Promise<void> {
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): no rpc`);
    const { data: remaining, error } = await admin.rpc(SAVE_JOURNAL_DELETE_FN, { p_user_id: uid, p_token: secret });
    if (error) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): ${error.code ?? 'unknown'}`);
    requireZeroResidue(remaining, SAVE_JOURNAL_TABLE);
    await readbackSaveJournalZero(admin, uid);
}

/** The claim's identity: the SHA-256 the database keeps for the one-time secret (token_sha256). In memory only; never logged. */
export function saveJournalClaimId(secret: string): string { return createHash('sha256').update(secret, 'utf8').digest('hex'); }

/**
 * CB (PM, on RF-0001): the claim id of the secret a delete is ABOUT to present, or null when it cannot be computed (not a
 * non-empty string, or hashing threw). A wrapper that takes the secret separately from its proof binds the two with this before
 * any delete call: the proof is only about the claim the secret actually names.
 */
function presentedSecretClaimId(secret: unknown): string | null {
    if (typeof secret !== 'string' || secret.length === 0) return null;
    try { return saveJournalClaimId(secret); } catch { return null; }
}

/** A monotonic clock (fractional ms), so "read after the denial" is decided by order, not by a wall clock that can repeat. */
const proofClock = (): number => performance.timeOrigin + performance.now();

/**
 * The trusted independent readback (`count_account_save_journal_v1`, service_role, keyed by exactly one owner id, the same call
 * `readbackSaveJournalZero` makes), stamped with when its answer came back. Never throws: a missing rpc, an error or a thrown
 * call is `unreadable`. The run it is bound to is the run that reads it (the count function itself takes only the owner id).
 */
export async function readFreshSaveJournalCount(admin: Pick<AdminClient, 'rpc'>, uid: string, run: string,
    clock: () => number = proofClock): Promise<FreshJournalReadback> {
    if (typeof admin.rpc !== 'function') return { status: 'unreadable' };
    try {
        const { data, error } = await admin.rpc(SAVE_JOURNAL_COUNT_FN, { p_user_id: uid });
        const readAt = clock();
        if (error) return { status: 'unreadable' };
        return { status: 'read', run, ownerId: uid, count: data, readAt };
    } catch {
        return { status: 'unreadable' };
    }
}

/**
 * THIS leg's own save-journal delete in the ordinary teardown (w7-time §1b; the PM's ruling, option 1, narrowly). Identical to
 * `clearDeletedAccountSaveJournal` except for one answer: a 42501 from the delete. A sibling leg's run-wide sweep can re-key this
 * claim between this leg's Auth deletion and this delete, finish the journal itself, and leave this leg's secret refused. That
 * refusal is accepted ONLY when `journalDenialSettledVerdict` returns PASS: this exact run, leg, owner and claim's deletion
 * proven, residue zero, and a fresh owner-bound readback taken after the denial is exactly zero. HOLD and FAIL throw the same
 * `delete failed` step as before (so the cleanup, J6 and the report gate exactly as they do today), naming the verdict and its
 * closed reason. Every other error code throws exactly as before. Reason codes only; never the uid, the secret or provider text.
 * CB (PM): BEFORE any delete call, the secret supplied must be the claim the proof names: its SHA-256 equals the scope's and the
 * deletion proof's claim id. A mismatch makes no delete call and throws `claim fail=wrong_claim`; a secret whose digest cannot be
 * computed throws `claim hold=claim_digest_unknown` (same `save_journal_delete` step). Accepting a denial does not say which sweep
 * finished the claim: the final exact-run inventory still decides whether any claim of the run is outstanding.
 */
export async function clearOwnDeletedAccountSaveJournal(admin: Pick<AdminClient, 'rpc'>, proof: {
    scope: JournalDenialScope; deletion: ProvenJournalOwnerDeletion; residue: JournalOwnerResidueRead }, secret: string,
    clock: () => number = proofClock): Promise<void> {
    const uid = proof.scope.ownerId;
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): no rpc`);
    // CB: bind the secret actually supplied to the claim this proof names, before the database sees it.
    const presentedClaimId = presentedSecretClaimId(secret);
    if (presentedClaimId === null) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): claim hold=claim_digest_unknown`);
    if (presentedClaimId !== proof.scope.claimId || (proof.deletion && presentedClaimId !== proof.deletion.claimId)) {
        throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): claim fail=wrong_claim`);
    }
    const { data: remaining, error } = await admin.rpc(SAVE_JOURNAL_DELETE_FN, { p_user_id: uid, p_token: secret });
    if (error) {
        const deniedAt = clock();
        if (error.code !== SAVE_JOURNAL_SWEEP_DENIAL_CODE) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): ${error.code ?? 'unknown'}`);
        const readback = await readFreshSaveJournalCount(admin, uid, proof.scope.run, clock);
        const v = journalDenialSettledVerdict({ denial: { code: error.code, at: deniedAt }, expected: proof.scope, deletion: proof.deletion,
            residue: proof.residue, readback, presentedClaimId });
        if (v.verdict !== 'PASS') {
            throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): ${SAVE_JOURNAL_SWEEP_DENIAL_CODE} ${v.verdict.toLowerCase()}=${v.reason}`);
        }
        // Not prefixed RUN_OWNED_CLEANUP (that is the verdict line). Counts-only, like the sweep and resume lines. It names no sweep:
        // the denial is accepted on a proven scope and a zero readback; the final exact-run inventory decides what is outstanding.
        console.log('RUN_SAVE_JOURNAL_DENIAL denial accepted: proven scope, zero readback');
        return;
    }
    requireZeroResidue(remaining, SAVE_JOURNAL_TABLE);
    await readbackSaveJournalZero(admin, uid);
}

/**
 * A residue readback proves zero only when it returned a COUNTED zero. A `{ count: null, error: null }` read is an
 * unknown, not an empty table (CLI Dev 2026-10-18: `count ?? 0` let all 23 null reads emit `residue=0`), so anything
 * other than a non-negative safe integer fails closed, and a positive count is residue. Reason codes only: the table
 * name is public schema, never a uid or row.
 */
export function requireZeroResidue(count: unknown, table: string): void {
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw new Error(`cleanup residue count on ${table} was not a counted integer — residue UNPROVEN (fail closed)`);
    }
    if (count !== 0) throw new Error(`cleanup found run-owned residue in ${table} (fail closed): count=${count}`);
}

export const RUN_OWNED_PREFIX_RE = /^(private-proof-|retention-proof-|rwt-journey-)/;

/**
 * Delete exactly the run-owned account and prove no residue remains. Fail-closed throughout.
 *
 * @returns the UID that was cleaned up, or '' when no signup had been attempted.
 */
/**
 * The step a failed cleanup stopped at, as a CLOSED code (AHT-01 baseline run 42796353079 recorded only "deletion or residue
 * readback failed"). Matched against this module's own throw sites; table names only from the fixed inventory above; anything
 * else, including provider text, is `unknown`. Content-safe for a public log.
 */
export function cleanupFailureStep(error: unknown): string {
    const m = String((error as { message?: unknown } | null)?.message ?? '');
    const tables = new Set<string>([...RESIDUE_CHECKS.map((c) => c.table), ...PRE_DELETE_TABLES, SAVE_JOURNAL_TABLE]);
    const table = (re: RegExp, code: string) => { const t = re.exec(m)?.[1]; return t && tables.has(t) ? `${code}:${t}` : null; };
    return (/^cleanup getUserById failed/.test(m) && 'get_user')
        || (/^cleanup recovery listUsers failed/.test(m) && 'recovery_list_users')
        || (/^cleanup_uid_email_disagreement/.test(m) && 'uid_email_disagreement')
        || (/^cleanup_refused_non_run_owned_account/.test(m) && 'non_run_owned')
        || (/^cleanup_run_binding_mismatch/.test(m) && 'run_binding_mismatch')
        || (/^cleanup requires admin client/.test(m) && 'no_admin')
        || table(/^cleanup ([a-z_]+) pre-delete failed/, 'pre_delete')
        || table(/^cleanup ([a-z_]+) claim failed/, 'save_journal_claim')
        || table(/^cleanup ([a-z_]+) resume failed/, 'save_journal_resume')
        || table(/^cleanup ([a-z_]+) delete failed/, 'save_journal_delete')
        || table(/^cleanup ([a-z_]+) sweep failed/, 'save_journal_sweep')
        || (/^cleanup take settlement (read|close) failed/.test(m) && 'settle_takes')
        || (/^cleanup trial_entitlements unowned delete failed/.test(m) && 'entitlement_unowned_delete')
        || (/^cleanup_entitlement_rebound/.test(m) && 'entitlement_rebound')
        || (/^cleanup deleteUser blocked by an unsettled take/.test(m) && 'delete_user_unsettled_take')
        || (/^cleanup deleteUser failed/.test(m) && 'delete_user')
        || ((/^post-delete verify/.test(m) || /auth user must be gone/.test(m)) && 'post_delete_verify')
        || table(/^cleanup residue query on ([a-z_]+) failed/, 'residue_query')
        || table(/^cleanup found run-owned residue in ([a-z_]+)/, 'residue_found')
        || table(/^cleanup residue count on ([a-z_]+) was not a counted integer/, 'residue_unproven')
        || 'unknown';
}

/** One `sessions` row as the take settlement reads it. */
export interface TakeRow { id: string; status: string | null; lease_id: string | null; recording_fenced_at: string | null; created_at?: string | null; expires_at?: string | null; updated_at?: string | null }

/** One `active_recording_lease` row as the take settlement reads it. */
export interface LeaseRow { lease_id: string | null; heartbeat_at: string | null }

/**
 * #1643 SAVE OBLIGATIONS (backend/supabase/migrations/20261020230653_account_pending_completion_journal_1643.sql).
 *
 * `account_save_delete_guard` (BEFORE DELETE ON auth.users) raises "account admitted save unsettled" while ANY
 * `account_save_obligations` row of the account is not `completed`. An obligation is written when a lease is acquired
 * (`zz_account_save_obligation` on active_recording_lease) and when a session is inserted or changes status
 * (`zz_account_save_session_obligation`). It becomes `completed` ONLY when its take's session is `completed`, or `failed`
 * while carrying a lease or a recording fence. No timer and no lease DELETE settles it, and service_role cannot read or
 * write the table. Auth's `deleteUser()` reports the guard only as a generic database error, which is why AHT-02/04/05/06/
 * 10/12/13/14 (rc-gates runs 43156311609 … 43156426616) all stopped at `delete_user` while AHT-03/09/11, whose every take
 * saved, cleaned up to residue 0.
 *
 * Pure: which of the account's takes are already settled, which are still OPEN and anchored (status `active` under a lease
 * or a fence: the only shape a status write to `failed` settles, and the only one `_ss_fence_session_writes_1476` always lets
 * become `failed` with its transcript unchanged), and which no status write can settle (no lease and no fence, or any status
 * other than active/completed/failed).
 */
export function classifyTakes(rows: readonly TakeRow[]): { settled: number; closable: TakeRow[]; unsettleable: number } {
    let settled = 0; let unsettleable = 0; const closable: TakeRow[] = [];
    for (const row of rows) {
        const anchored = row.lease_id !== null || row.recording_fenced_at !== null;
        if (row.status === 'completed' || (row.status === 'failed' && anchored)) settled += 1;
        else if (anchored && row.status === 'active') closable.push(row);
        else unsettleable += 1;
    }
    return { settled, closable, unsettleable };
}

/**
 * Pure: leases the account still holds that no session row was created under. Each one is an obligation that only a session
 * under that lease could settle — a Start that failed or was abandoned before the take existed (denied microphone, failed
 * model, leaving during a cold Start). A lease already RELEASED leaves the same obligation and is invisible here.
 */
export function leaseOnlyTakes(leaseIds: readonly (string | null)[], rows: readonly TakeRow[]): number {
    const bound = new Set(rows.map((r) => r.lease_id).filter((l): l is string => l !== null));
    return leaseIds.filter((l): l is string => typeof l === 'string' && !bound.has(l)).length;
}

/**
 * Sam, reviews of the 2026-11-12 cleanup patch (v1, v2): closing a take as `failed` is final (`lease_revoked: this take is
 * closed and cannot be revived`), so if the close wins first, a later save of that take is LOST. No timer bounds that: a
 * request the page sent before it closed can still be admitted at the server later (the 3 s statement timeout bounds a
 * statement once it runs, not the network or queueing before it), so v3 waits for nothing and proves instead:
 *  - the caller opts in (only the RWT journeys, which record the harness's synthetic fixture), and proves through
 *    `writersClosedAt` that every page that could write for this account was closed (the harness parity tap's own close);
 *  - every save the pages sent was ANSWERED (`unsettledSaves`, from the same tap): an answered save has finished at the
 *    server. A take named by a save that was sent and never answered (failed, aborted or still open when its page closed)
 *    is never closed; a save whose take cannot be read from its request refuses every close;
 *  - the account is bound to THIS run (`app_metadata.ct_run`), not an unbound local account;
 *  - every browser context of the journey's browsers is one the tap watches (`writersClosedAt` is null otherwise), so no
 *    save can come from a page the tap cannot see;
 *  - the fresh read shows no writer after the pages closed: a lease heartbeat stamped later, a session expiry pushed past
 *    what a heartbeat before the close could set, an open take written later (an at-cap heartbeat writes only
 *    `updated_at`), or a take created later. Any of them means another writer exists, and NOTHING is closed. These are
 *    database stamps (`now()`, the writing transaction's start) judged against the runner's clock, so they are a backstop
 *    for an unseen writer, not the save drain: a database clock behind the runner, or a transaction that began before the
 *    close, can stamp a later write earlier. The save drain is the answered-save proof above;
 *  - each write still names the row, the account and the `active` status it read, so a save that lands first wins, and only
 *    rows the database reports changed are counted.
 */
export interface StoppedTakeProof {
    /** Harness clock (ms) at which every page that could write for this account was proven closed; null when unproven. */
    writersClosedAt: () => number | null;
    /** Saves those pages sent and never got an answer for: the takes they name, and how many name none readable. null = unobserved. */
    unsettledSaves: () => { sessionIds: readonly string[]; unnamed: number } | null;
}

/** `heartbeat_session` sets a take's `expires_at` to now() + 5 minutes; a later expiry means a heartbeat after the close. */
const SESSION_HEARTBEAT_EXTENSION_MS = 5 * 60_000;

const isTakeRow = (r: unknown): r is TakeRow => {
    const o = r as Record<string, unknown> | null;
    const optionalText = (v: unknown) => v === undefined || v === null || typeof v === 'string';
    return !!o && typeof o.id === 'string' && (o.status === null || typeof o.status === 'string')
        && (o.lease_id === null || typeof o.lease_id === 'string') && (o.recording_fenced_at === null || typeof o.recording_fenced_at === 'string')
        && optionalText(o.created_at) && optionalText(o.expires_at) && optionalText(o.updated_at);
};
const isLeaseRow = (r: unknown): r is LeaseRow => {
    const o = r as Record<string, unknown> | null;
    return !!o && (o.lease_id === null || typeof o.lease_id === 'string') && (o.heartbeat_at === undefined || o.heartbeat_at === null || typeof o.heartbeat_at === 'string');
};

async function readTakes(admin: AdminClient, uid: string): Promise<{ rows: TakeRow[]; leases: LeaseRow[] }> {
    const { data, error } = await admin.from('sessions').select('id,status,lease_id,recording_fenced_at,created_at,expires_at,updated_at').eq('user_id', uid);
    if (error || !Array.isArray(data) || !data.every(isTakeRow)) throw new Error('cleanup take settlement read failed (fail closed)');
    const { data: leases, error: leaseErr } = await admin.from('active_recording_lease').select('lease_id,heartbeat_at').eq('user_id', uid);
    if (leaseErr || !Array.isArray(leases) || !leases.every(isLeaseRow)) throw new Error('cleanup take settlement read failed (fail closed)');
    return { rows: data as TakeRow[], leases: leases as LeaseRow[] };
}

/** Why a run-bound, opted-in settlement closed nothing it could otherwise have closed (counts-only log; no ids). */
export type SettlementRefusal = 'pages_open' | 'saves_unobserved' | 'save_unnamed' | 'close_moved' | 'writer_after_close';
export interface TakeSettlement { closed: number; unsettleable: number; leaseOnly: number; notStopped: number; refused?: SettlementRefusal }

/** Pure: true when the fresh read shows a writer after `closedAt` (any heartbeat, a write to an open take, or a take created, after it). */
export function writerAfter(closedAt: number, r: { rows: readonly TakeRow[]; leases: readonly LeaseRow[] }): boolean {
    const after = (iso: string | null | undefined, bound: number) => {
        const t = iso ? Date.parse(iso) : Number.NaN;
        return !Number.isFinite(t) || t > bound;
    };
    return r.leases.some((l) => after(l.heartbeat_at, closedAt))
        || r.rows.some((row) => after(row.created_at, closedAt))
        || r.rows.some((row) => row.status === 'active' && row.updated_at !== null && row.updated_at !== undefined && after(row.updated_at, closedAt))
        || r.rows.some((row) => row.expires_at !== null && row.expires_at !== undefined && after(row.expires_at, closedAt + SESSION_HEARTBEAT_EXTENSION_MS));
}

/**
 * Close this run-owned account's own STOPPED takes as the product's Discard would, so the deletion guard can pass, and report
 * (counts only) what stays open. Runs only after the UID/email/run-binding checks have passed. Without `stopped` (every
 * caller but the RWT journeys) or for an account not bound to this run, it only reads.
 */
export async function settleRunOwnedTakes(admin: AdminClient, uid: string,
    scope: { runBound: boolean; stopped?: StoppedTakeProof } = { runBound: false }): Promise<TakeSettlement> {
    const first = await readTakes(admin, uid);
    const report = (r: { rows: TakeRow[]; leases: LeaseRow[] }, closed: number, refused?: SettlementRefusal): TakeSettlement => {
        const c = classifyTakes(r.rows);
        const out: TakeSettlement = { closed, unsettleable: c.unsettleable, leaseOnly: leaseOnlyTakes(r.leases.map((l) => l.lease_id), r.rows), notStopped: c.closable.length };
        return refused ? { ...out, refused } : out;
    };
    const { stopped } = scope;
    if (!stopped || !scope.runBound || classifyTakes(first.rows).closable.length === 0) return report(first, 0);

    const closedAt = stopped.writersClosedAt();
    if (closedAt === null || !Number.isFinite(closedAt)) return report(first, 0, 'pages_open');
    const unsettled = stopped.unsettledSaves();
    if (!unsettled) return report(first, 0, 'saves_unobserved');
    if (unsettled.unnamed !== 0) return report(first, 0, 'save_unnamed');
    const inFlight = new Set(unsettled.sessionIds.map((id) => id.toLowerCase()));

    const fresh = await readTakes(admin, uid);
    // The pages must still be closed, at the same moment, after the read; and no writer may show after that moment.
    if (stopped.writersClosedAt() !== closedAt) return report(fresh, 0, 'close_moved');
    if (writerAfter(closedAt, fresh)) return report(fresh, 0, 'writer_after_close');

    let closed = 0;
    for (const row of classifyTakes(fresh.rows).closable) {
        if (inFlight.has(row.id.toLowerCase())) continue; // a save of this take was sent and never answered: it may still be admitted
        // The query builder is the receiver: never detach `update` from it (Sam reproduced a TypeError with the real client).
        const sessions = admin.from('sessions');
        if (typeof sessions.update !== 'function') throw new Error('cleanup take settlement close failed (fail closed): no update');
        // Exactly this row of this account, and only while it is still the `active` take that was read: a save that lands
        // first wins, and the guard then judges what it left. Only rows the database returns as changed are counted.
        const { data, error: upErr } = await sessions.update({ status: 'failed' }).eq('id', row.id).eq('user_id', uid).eq('status', 'active').select('id');
        if (upErr || !Array.isArray(data)) throw new Error('cleanup take settlement close failed (fail closed)');
        closed += data.length;
    }
    return report(await readTakes(admin, uid), closed);
}

/**
 * Run 51804393186 (J1.a/J1.b): the ended J1 coaching job left ONE take active, anchored to its lease, with an admitted save
 * obligation, so the ordinary guarded delete refuses the account. This is NOT the ordinary stopped-writer settlement: it asserts
 * no writer-stop or answered-save evidence. It is a distinct synthetic discard, authorized only through the reviewed single-target
 * leg route for J1AB_RECOVERY_TARGET with its protected pin, after the recovery authority, the terminal original attempt, the age
 * floor, the fresh identity re-read and the pin re-check have all passed.
 *
 * It re-reads, at mutation time, the exact shape the audit found, as far as the service role can read it: exactly 3 completed,
 * 1 failed and 1 active take, the active one anchored to its lease and unfenced; no live recording lease; a save journal of
 * exactly 5 rows (4 completed and the 1 admitted for the active take, by count); and a profile with no billing customer.
 * Anything else closes nothing and holds. Then ONE guarded update closes exactly that row, only while it is still `active`:
 * the database serializes it against a late save (a save that commits first wins and the update changes nothing; a save after
 * it is refused with lease_revoked), proven on real Postgres in tests/db/run-owned-take-close-recovery-realpg.test.mjs. Only
 * exactly one changed row, read back as `failed` with every other take unchanged, lets the guarded delete go on. The take is
 * reported as a synthetic discard, never as a save.
 */
/** The exact audited facts of the one stopped take (J1AB_RECOVERY_TARGET, nightly-recovery-record.cjs). */
export type SyntheticDiscardExpected = { auditedExpiresAt?: string; auditedFencedAt?: string; auditedFenceReason?: string };
/** The fence reasons the product writes (1476 F1 'displaced'; 'save_only'); any other is logged as `other`, never echoed. */
const FENCE_REASONS = new Set(['displaced', 'save_only']);
/** The one account the synthetic discard may touch: the pinned run's exact binding, address and protected pin. Pure. */
export function syntheticDiscardTargetHolds(proof: { accountDigest: unknown }, uid: string, email: string, original: RunBinding): boolean {
    const t = J1AB_RECOVERY_TARGET;
    const binding: RunBinding = { repository: 'relativityE/speaksharp', workflow: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
        runId: t.runId, runAttempt: String(t.attempt), role: 'rwt-journey' };
    const pin = typeof proof?.accountDigest === 'string' && /^[a-f0-9]{64}$/.test(proof.accountDigest) ? proof.accountDigest : null;
    const exact = new RegExp(`^rwt-journey-${t.accountLabel}-\\d{13}-${t.runId}@`);
    return pin !== null && sameRunBinding({ ct_run: original }, binding) && exact.test(email.toLowerCase()) && legAccountDigest(uid, t) === pin;
}
export const SYNTHETIC_DISCARD_SHAPE = Object.freeze({ completed: 3, failed: 1, active: 1, journalRows: 5 });
export const SYNTHETIC_DISCARD_LINE = 'RUN_TAKE_SYNTHETIC_DISCARD discarded=1 saved=0';
type DiscardTake = { id: string; status: string; lease_id: string | null; recording_fenced_at: string | null; recording_fenced_reason: string | null; expires_at: string | null };
const isDiscardTake = (r: unknown): r is DiscardTake => {
    const o = r as Record<string, unknown> | null;
    return !!o && typeof o.id === 'string' && typeof o.status === 'string'
        && (o.lease_id === null || typeof o.lease_id === 'string') && (o.recording_fenced_at === null || typeof o.recording_fenced_at === 'string')
        && (o.recording_fenced_reason === null || typeof o.recording_fenced_reason === 'string') && (o.expires_at === null || typeof o.expires_at === 'string');
};
/**
 * A timestamptz as the database returned it, to the microsecond, in one canonical UTC form; null for anything else (another offset,
 * more than six fractional digits, no seconds). Never through Date, which drops the microseconds.
 */
export function canonicalUtcMicros(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|\+00(?::?00)?)$/.exec(v);
    return m ? `${m[1]}T${m[2]}.${(m[3] ?? '').padEnd(6, '0')}Z` : null;
}
export async function syntheticDiscardStoppedTake(admin: AdminClient, uid: string, expected: SyntheticDiscardExpected = J1AB_RECOVERY_TARGET): Promise<TakeSettlement> {
    const hold = (): never => { throw new Error('cleanup_recovery_eligibility_unproven (HOLD)'); };
    const readShape = async (): Promise<DiscardTake[]> => {
        const { data, error } = await admin.from('sessions').select('id,status,lease_id,recording_fenced_at,recording_fenced_reason,expires_at').eq('user_id', uid);
        if (error || !Array.isArray(data) || !data.every(isDiscardTake)) hold();
        return data as DiscardTake[];
    };
    const count = (rows: DiscardTake[], status: string) => rows.filter((r) => r.status === status).length;
    const rows = await readShape();
    const open = rows.filter((r) => r.status === 'active');
    if (rows.length !== 5 || count(rows, 'completed') !== SYNTHETIC_DISCARD_SHAPE.completed || count(rows, 'failed') !== SYNTHETIC_DISCARD_SHAPE.failed
        || open.length !== SYNTHETIC_DISCARD_SHAPE.active) hold();
    const [take] = open;
    if (typeof take.lease_id !== 'string' || take.lease_id === '') hold();
    // The original run fenced the take before its cleanup claim (the next take's acquire displaced it, 1476 F1). Only that exact
    // audited fence matches, to the microsecond and by reason: none, another time or another reason is not the audited take.
    if (typeof expected.auditedFencedAt !== 'string' || typeof expected.auditedFenceReason !== 'string' || typeof expected.auditedExpiresAt !== 'string') hold();
    if (canonicalUtcMicros(take.recording_fenced_at) !== expected.auditedFencedAt || take.recording_fenced_reason !== expected.auditedFenceReason) hold();
    const readFence = take.recording_fenced_at as string;
    const fenceReason = FENCE_REASONS.has(take.recording_fenced_reason as string) ? take.recording_fenced_reason : 'other';
    // The product's own expiry rule, pinned: the take's expiry must be exactly the audited one, to the microsecond. Any heartbeat
    // since the audit moved it (heartbeat_session sets now() + 5 minutes) and no clock can make a moved expiry match again.
    if (canonicalUtcMicros(take.expires_at) !== expected.auditedExpiresAt) hold();
    const readExpiry = take.expires_at as string;
    const { data: leases, error: leaseErr } = await admin.from('active_recording_lease').select('lease_id').eq('user_id', uid);
    if (leaseErr || !Array.isArray(leases) || leases.length !== 0) hold();
    const rpc = admin.rpc;
    if (typeof rpc !== 'function') return hold();
    const { data: journalRows, error: journalErr } = await rpc.call(admin, SAVE_JOURNAL_COUNT_FN, { p_user_id: uid });
    if (journalErr || journalRows !== SYNTHETIC_DISCARD_SHAPE.journalRows) hold();
    const { data: profiles, error: profileErr } = await admin.from('user_profiles').select('id,stripe_customer_id').eq('id', uid);
    if (profileErr || !Array.isArray(profiles) || profiles.length !== 1) hold();
    const profile = (profiles as Array<Record<string, unknown>>)[0];
    if (profile.id !== uid || profile.stripe_customer_id !== null) hold();

    const sessions = admin.from('sessions');
    if (typeof sessions.update !== 'function') return hold();
    const filtered = sessions.update({ status: 'failed' }).eq('id', take.id).eq('user_id', uid).eq('lease_id', take.lease_id).eq('status', 'active')
        .eq('expires_at', readExpiry).eq('recording_fenced_at', readFence).eq('recording_fenced_reason', expected.auditedFenceReason as string);
    // The same row as the read, enforced by the database in the one update: same owner, session and lease, still active, still the
    // exact audited expiry and the exact audited fence (the strings the database returned, never re-serialised). A save, a re-fence
    // or a heartbeat between the read and here leaves the row unmatched, and nothing changes.
    const { data: changed, error: upErr } = await filtered.select('id');
    if (upErr || !Array.isArray(changed) || changed.length !== 1) hold();
    const after = await readShape();
    const others = (list: DiscardTake[]) => list.filter((r) => r.id !== take.id).map((r) => `${r.id}:${r.status}`).sort().join();
    if (after.length !== 5 || after.find((r) => r.id === take.id)?.status !== 'failed' || others(after) !== others(rows)) hold();
    // Counts only: the one take was discarded unsaved; nothing was saved for it.
    console.log(`${SYNTHETIC_DISCARD_LINE} fence_reason=${fenceReason}`);
    return { closed: 1, unsettleable: 0, leaseOnly: 0, notStopped: 0 };
}

/**
 * The run that owns a run-bound resource has STOPPED: both its exact owning attempt and its latest attempt read back from GitHub as
 * the same completed attempt (id, attempt number, repository, supported workflow, `completed` with a conclusion). Age is not proof
 * that writers stopped, and a completed old attempt must never authorize touching a rerun's resources. Public repository read,
 * fixed API origin, no redirects; any unavailable, active, changed-attempt or malformed answer is NOT terminal. Shared by the
 * account deletion below and the #1811 feedback-fence recovery (Sam, #1860 review: before every close, clean or delete).
 */
export async function runAttemptsTerminal(original: RunBinding, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    if (isNightlyRecoveryBinding(original)) return nightlyAttemptIsTerminal(original, fetchImpl);
    if (!original.workflow.startsWith(`${original.repository}/.github/workflows/rc-gates.yml@refs/`)) return false;
    try {
        for (const suffix of [`/attempts/${original.runAttempt}`, '']) {
            const response = await fetchImpl(`https://api.github.com/repos/${original.repository}/actions/runs/${original.runId}${suffix}`, {
                headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) return false;
            const run = await response.json() as { id?: unknown; run_attempt?: unknown; repository?: { full_name?: unknown }; path?: unknown;
                status?: unknown; conclusion?: unknown } | null;
            if (!run || String(run.id) !== original.runId || String(run.run_attempt) !== original.runAttempt
                || run.repository?.full_name !== original.repository || run.path !== '.github/workflows/rc-gates.yml'
                || run.status !== 'completed' || typeof run.conclusion !== 'string' || !run.conclusion) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/** Counts only: what the take settlement did, for the Actions log (content-free, like the verdict line). */
function writeTakeSettlementLine(t: TakeSettlement): void {
    // Not prefixed RUN_OWNED_CLEANUP: that prefix is the verdict line, which readers match by prefix.
    console.log(`RUN_TAKE_SETTLEMENT closed=${t.closed} not_stopped=${t.notStopped} unsettleable=${t.unsettleable} lease_only=${t.leaseOnly}`
        + (t.refused ? ` refused=${t.refused}` : ''));
}

/** Exact source families only; selectors and the destructive recovery guard share this boundary. */
export function isRecoverableInterruptedRunBinding(binding: RunBinding, repository: string): boolean {
    return binding.repository === repository &&
        (binding.workflow.startsWith(`${repository}/.github/workflows/rc-gates.yml@refs/`) ||
            isNightlyRecoveryBinding(binding));
}

/**
 * The recovery run's own authority over the ORIGINAL binding, from its environment alone (no account read): a separately
 * dispatched rc-gates run on main at the acknowledged SHA, first attempt, of the same repository, naming another run whose id the
 * address carries. Shared by the ordinary recovery deletion (which also requires the account's binding to be the original) and
 * the recovery restart after Auth deletion (where the database checks the original against the claim instead).
 */
function recoveryAuthorityHolds(recovery: { originalBinding: RunBinding; dispatchSha: string; deleteAck: string }, mine: RunBinding | null,
    createdEmail: string): boolean {
    const { originalBinding: original, dispatchSha, deleteAck } = recovery;
    const parsed = currentRunBinding({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: original.repository,
        GITHUB_WORKFLOW_REF: original.workflow, GITHUB_RUN_ID: original.runId, GITHUB_RUN_ATTEMPT: original.runAttempt });
    return !!mine && !!parsed && sameRunBinding({ ct_run: original }, parsed)
        && original.repository === mine.repository
        && isRecoverableInterruptedRunBinding(original, mine.repository)
        && createdEmail.toLowerCase().split('@')[0].endsWith(`-${original.runId}`)
        && original.runId !== mine.runId
        && /^[a-f0-9]{40}$/.test(dispatchSha) && process.env.GITHUB_SHA === dispatchSha
        && process.env.GITHUB_REF === 'refs/heads/main' && mine.runAttempt === '1'
        && deleteAck === `RWT-INTERRUPTED-RUN-RECOVERY-DELETE@${dispatchSha}`;
}

/** Every uid-keyed relational residue readback of a deleted account. Fail-closed. */
async function proveUidResidueZero(admin: Pick<AdminClient, 'from'>, uid: string): Promise<void> {
    for (const { table, column } of RESIDUE_CHECKS) {
        const { count, error: rErr } = await admin
            .from(table).select(column, { count: 'exact', head: true }).eq(column, uid);
        if (rErr) throw new Error(`cleanup residue query on ${table} failed (fail closed): ${rErr.message}`);
        requireZeroResidue(count, table);
    }
}

/** Every relational residue readback of a deleted account (by uid, and its trial entitlement by address). Fail-closed. */
async function proveRelationalResidueZero(admin: AdminClient, uid: string, email: string): Promise<void> {
    await proveUidResidueZero(admin, uid);

    const { count: teCount, error: teResErr } = await admin
        .from('trial_entitlements').select('email', { count: 'exact', head: true }).eq('email', email.toLowerCase());
    if (teResErr) throw new Error(`cleanup residue query on trial_entitlements failed (fail closed): ${teResErr.message}`);
    requireZeroResidue(teCount, 'trial_entitlements');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * RESTART WITH NO ACCOUNT ID (Sam, #1906 review: "the actual restarted runner still has to prove it can find that account after
 * deletion"). A process that died after an Auth deletion took the account's id and the claim secret with it; a fresh process of
 * the SAME run has only its run binding. The database finds every claim made with exactly `binding` whose account is gone, gives
 * them a fresh secret and returns ONE value with their ids and count; each is then finished like the first attempt: every
 * uid-keyed residue readback, the journal delete with the new secret, and the independent readback. (The trial entitlement,
 * keyed by address, was removed before the Auth deletion; the address is not known here.) Another run's binding finds nothing.
 * Returns how many were finished. Fail-closed: a missing rpc, any error (including more than 100 claims for one run, refused by
 * the database before it re-keys anything), an answer that is malformed or does not prove it lists every re-keyed id (count,
 * distinct ids) or any non-zero residue throws, and an incomplete answer deletes nothing. Counts only in the log.
 * SW (three legs; the PM's ruling, option A, narrowly): only the ordinary teardown passes `acceptProvenSweepDenial`, and only then may a
 * 42501 on the delete of an id THIS answer returned be accepted, via `clearSweptDeletedAccountSaveJournal`. The interrupted-run
 * recovery and the canary call this without it and answer a 42501 exactly as before. CB: the answer carries the claim id of the
 * very secret presented to the resume call, so each per-id delete is bound to the re-key this answer reports.
 */
export async function finishRunSaveJournalCleanups(admin: Pick<AdminClient, 'rpc' | 'from'> & Partial<Pick<AdminClient, 'auth'>>,
    binding: RunBinding | Readonly<{ [key: string]: string }>,
    /** Ordinary teardown only (SW, PM option A): a 42501 on an id this sweep's answer returned may be accepted by the sweep verdict. */
    opts: { acceptProvenSweepDenial?: boolean; clock?: () => number } = {}): Promise<number> {
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} sweep failed (fail closed): no rpc`);
    const clock = opts.clock ?? proofClock;
    const secret = newSaveJournalSecret();
    // CB: the claim every id of this answer is re-keyed to, from the exact secret presented below. In memory only; never logged.
    const claimId = saveJournalClaimId(secret);
    const { data, error } = await admin.rpc(SAVE_JOURNAL_RUN_RESUME_FN, { p_run_binding: { ...binding }, p_token: secret });
    const answeredAt = clock();
    if (error) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} sweep failed (fail closed): ${error.code ?? 'unknown'}`);
    const ids = runResumeIds(data);
    // Sam, #1906 review: an answer that does not prove it carries EVERY re-keyed id deletes nothing (the claims stay with this
    // run's binding; the next sweep of this run re-keys and finishes them).
    if (!ids) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} sweep failed (fail closed): malformed`);
    for (const uid of ids) {
        await proveUidResidueZero(admin, uid);
        if (!opts.acceptProvenSweepDenial) {
            await clearDeletedAccountSaveJournal(admin, uid, secret);
            continue;
        }
        const residue = { ownerId: uid, count: 0, readAt: clock() };
        await clearSweptDeletedAccountSaveJournal(admin, { authority: { binding, ids, answeredAt, claimId }, target: { binding, ownerId: uid }, residue },
            secret, clock);
    }
    console.log(`RUN_SAVE_JOURNAL_SWEEP finished=${ids.length}`);
    return ids.length;
}

/**
 * A PROVEN Auth re-read of exactly `uid` (`authUserGoneVerdict`: the recognized not-found error, or an explicit `data.user === null`),
 * stamped when it came back. Anything else is null, so the sweep verdict HOLDs `deletion_unproven`: a user, another error, no auth,
 * a thrown read, no answer, or a malformed "success" (`{data: undefined}`, `{data: {}}`, `{data: {user: undefined}}`), which
 * `data?.user ?? null` used to read as not-found (PM, on set-claim-bind).
 */
async function readSweptOwnerDeletion(admin: Partial<Pick<AdminClient, 'auth'>>, uid: string, clock: () => number): Promise<SweptOwnerDeletion | null> {
    const getUserById = admin.auth?.admin?.getUserById;
    if (typeof getUserById !== 'function') return null;
    let read: unknown;
    try {
        read = await getUserById.call(admin.auth?.admin, uid);
    } catch {
        return null;
    }
    const provenAt = clock();
    return authUserGoneVerdict(read).verdict === 'PROVEN' ? { ownerId: uid, provenAt } : null;
}

/**
 * The SWEEP's delete of one id its own resume answer returned (SW, three legs; the PM's ruling, option A, narrowly). Identical to
 * `clearDeletedAccountSaveJournal` except for one answer: a 42501. Between this sweep's re-key and this delete, a sibling leg's
 * sweep can re-key the same claim again and finish it, leaving this sweep's secret refused. That refusal is accepted ONLY when
 * `sweepDenialSettledVerdict` returns PASS: the id appears exactly once in this sweep's own answer for this run and attempt, its Auth
 * deletion is confirmed by a not-found re-read, its residue was a counted zero, and a fresh owner-bound journal readback after the
 * denial is exactly zero. HOLD and FAIL throw the same `delete failed` step (so the sweep fails closed as before), naming the
 * verdict and its closed reason. Every other code throws exactly as before. A PASS names no sweep and does not prove the claim
 * row is gone (a sibling that re-keyed and crashed leaves one at zero rows): the final exact-run inventory still decides whether
 * a claim is outstanding. CB (PM): BEFORE any delete call, the secret supplied must be the one this sweep presented to its
 * resume call (its SHA-256 equals `authority.claimId`); a mismatch makes no delete call and throws `claim sweep_fail=wrong_claim`,
 * and a secret whose digest cannot be computed throws `claim sweep_hold=claim_digest_unknown` (same `save_journal_delete` step).
 */
export async function clearSweptDeletedAccountSaveJournal(admin: Pick<AdminClient, 'rpc'> & Partial<Pick<AdminClient, 'auth'>>, proof: {
    authority: { binding: object; ids: readonly string[]; answeredAt: number; claimId: string }; target: { binding: object; ownerId: string };
    residue: { ownerId: string; count: unknown; readAt: number } }, secret: string, clock: () => number = proofClock): Promise<'deleted' | 'accepted'> {
    const uid = proof.target.ownerId;
    if (typeof admin.rpc !== 'function') throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): no rpc`);
    // CB: bind the secret actually supplied to the claim this sweep's resume answer re-keyed, before the database sees it.
    const presentedClaimId = presentedSecretClaimId(secret);
    if (presentedClaimId === null) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): claim sweep_hold=claim_digest_unknown`);
    if (presentedClaimId !== proof.authority.claimId) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): claim sweep_fail=wrong_claim`);
    const { data: remaining, error } = await admin.rpc(SAVE_JOURNAL_DELETE_FN, { p_user_id: uid, p_token: secret });
    if (!error) {
        requireZeroResidue(remaining, SAVE_JOURNAL_TABLE);
        await readbackSaveJournalZero(admin, uid);
        return 'deleted';
    }
    const deniedAt = clock();
    if (error.code !== SAVE_JOURNAL_SWEEP_DENIAL_CODE) throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): ${error.code ?? 'unknown'}`);
    const deletion = await readSweptOwnerDeletion(admin, uid, clock);
    const readback = await readFreshSaveJournalCount(admin, uid, canonicalRunKey(proof.authority.binding), clock);
    const v = sweepDenialSettledVerdict({ denial: { code: error.code, at: deniedAt }, authority: { ...proof.authority, ids: [...proof.authority.ids] },
        target: proof.target, deletion, residue: proof.residue, readback, presentedClaimId });
    if (v.verdict !== 'PASS') {
        throw new Error(`cleanup ${SAVE_JOURNAL_TABLE} delete failed (fail closed): ${SAVE_JOURNAL_SWEEP_DENIAL_CODE} sweep_${v.verdict.toLowerCase()}=${v.reason}`);
    }
    // Counts-only, like the sweep line; not prefixed RUN_OWNED_CLEANUP (that is the verdict line). It names no sweep: the denial is
    // accepted on a proven scope and a zero readback; the final exact-run inventory decides whether a claim is outstanding.
    console.log('RUN_SAVE_JOURNAL_SWEEP_DENIAL denial accepted: proven scope, zero readback');
    return 'accepted';
}

/**
 * Whether a sweep failed because its answer could not be proven complete (more than the database's bound for one run, or an
 * answer that does not prove it carries every re-keyed id), not because a step failed. Nothing was deleted in either case.
 */
export function saveJournalSweepIncomplete(error: unknown): boolean {
    return error instanceof Error && /^cleanup account_save_obligations sweep failed \(fail closed\): (malformed|54000)$/.test(error.message);
}

/** The resume-by-run answer `{count, ids}`, accepted only when it is complete: distinct UUIDs, exactly `count` of them. */
function runResumeIds(data: unknown): string[] | null {
    if (!isPlainObject(data) || Object.keys(data).length !== 2 || !Number.isSafeInteger(data.count) || (data.count as number) < 0
        || !Array.isArray(data.ids) || data.ids.length !== data.count) return null;
    const ids = data.ids as unknown[];
    if (ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id)) || new Set(ids).size !== ids.length) return null;
    return ids as string[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** One run's open claims on deleted accounts, from the inventory: its binding (as stored), how many, and how many are recent. */
export interface SaveJournalRunEntry { binding: Record<string, unknown>; claims: number; recent: number }
/** The complete inventory of open save-journal claims (counts only; never an account id). */
export interface SaveJournalInventory { claims: number; live: number; unbound: number; runs: SaveJournalRunEntry[] }
export type SaveJournalInventoryRead =
    | { status: 'ok'; inventory: SaveJournalInventory }
    | { status: 'absent' }        // a database without the migration: no claim can exist
    | { status: 'incomplete' }    // the database refused to list them all (too many) or the answer does not prove completeness
    | { status: 'error' };        // any other error

const canonicalJson = (v: unknown): string => (isPlainObject(v)
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`
    : JSON.stringify(v));

/**
 * The inventory answer, accepted only when it proves it is complete (Sam, #1906 review: "prove complete inventory or return
 * HOLD"): non-negative integer counts that add up (claims = live + unbound + the sum over runs), each run listed once with an
 * object binding, at least one claim and no more recent claims than claims. Anything else is `null`.
 */
export function parseSaveJournalInventory(data: unknown): SaveJournalInventory | null {
    if (!isPlainObject(data) || Object.keys(data).length !== 4 || !Array.isArray(data.runs)) return null;
    const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
    const { claims, live, unbound } = data;
    if (!count(claims) || !count(live) || !count(unbound)) return null;
    const runs: SaveJournalRunEntry[] = [];
    const seen = new Set<string>();
    for (const r of data.runs as unknown[]) {
        if (!isPlainObject(r) || Object.keys(r).length !== 3 || !isPlainObject(r.binding) || !count(r.claims) || r.claims < 1
            || !count(r.recent) || r.recent > r.claims) return null;
        const key = canonicalJson(r.binding);
        if (seen.has(key)) return null;
        seen.add(key);
        runs.push({ binding: r.binding, claims: r.claims, recent: r.recent });
    }
    if (live + unbound + runs.reduce((n, r) => n + r.claims, 0) !== claims) return null;
    return { claims, live, unbound, runs };
}

/**
 * Read the complete inventory of open save-journal claims (bindings and counts only). `minAgeSeconds` splits each run's claims
 * into recent and older. Never throws: a database without the migration is `absent`; a refusal to list them all (54000), a
 * malformed answer or one that does not add up is `incomplete`; any other failure is `error`.
 */
export async function readSaveJournalInventory(admin: Pick<AdminClient, 'rpc'>, minAgeSeconds: number): Promise<SaveJournalInventoryRead> {
    if (typeof admin.rpc !== 'function') return { status: 'error' };
    let answer: { data: unknown; error: { code?: string } | null };
    try {
        answer = await admin.rpc(SAVE_JOURNAL_RUNS_FN, { p_min_age_seconds: minAgeSeconds }) as typeof answer;
    } catch {
        return { status: 'error' };
    }
    if (answer?.error) {
        if (answer.error.code === 'PGRST202') return { status: 'absent' };
        return { status: answer.error.code === '54000' ? 'incomplete' : 'error' };
    }
    const inventory = parseSaveJournalInventory(answer?.data);
    return inventory ? { status: 'ok', inventory } : { status: 'incomplete' };
}

/** The HOLD the single-target recovery reports when it will not start: the same one its eligibility checks raise. */
const RECOVERY_HOLD = 'cleanup_recovery_eligibility_unproven (HOLD)';

/**
 * READ only. The single-target recovery starts only when the account has no writer and its trial entitlement is its own:
 * no lease row, every take settled (completed, or failed under a lease or a fence), and exactly one entitlement at the exact
 * address, owned by this id. A failed or malformed read is a refusal too. Nothing is written here or before it.
 * This is not the authority at the deletion: `account_save_delete_guard` rechecks open saves inside the delete itself.
 *
 * @returns that entitlement's `updated_at`, exactly as read. Every re-bind of the row to another account stamps it anew
 * (ensure_trial_profile_for_new_user), and the Auth deletion's `SET NULL` does not, so it names this row as it was read.
 */
async function refuseRecoveryBeforeWrite(admin: AdminClient, uid: string, createdEmail: string): Promise<string> {
    try {
        const { rows, leases } = await readTakes(admin, uid);
        const takes = classifyTakes(rows);
        if (leases.length !== 0 || takes.closable.length !== 0 || takes.unsettleable !== 0) throw new Error('writer');
        const { data, error } = await admin.from('trial_entitlements').select('email,user_id,updated_at').eq('email', createdEmail.toLowerCase());
        if (error || !Array.isArray(data) || data.length !== 1) throw new Error('entitlement');
        const row = data[0] as { email?: unknown; user_id?: unknown; updated_at?: unknown } | null;
        if (!row || row.email !== createdEmail.toLowerCase() || row.user_id !== uid) throw new Error('entitlement');
        if (typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) throw new Error('entitlement');
        return row.updated_at;
    } catch {
        throw new Error(RECOVERY_HOLD);
    }
}

/**
 * Delete the trial entitlement at exactly this address only while it is still the row that was read (`updated_at` unchanged)
 * and has NO owner, and say how many rows went (0 or 1). Called only after the Auth deletion is proven.
 * `user_id IS NULL` protects an account that signed up again with the address (the row is re-bound to it, keeping its dates);
 * the stamp protects a row that was re-bound and orphaned again in between, which is no longer this account's to remove.
 */
export async function deleteUnownedTrialEntitlement(admin: Pick<AdminClient, 'from'>, createdEmail: string, updatedAt: string): Promise<number> {
    // The shared client type models only `delete().eq()`; this one chain narrows further and returns the rows it removed.
    type Narrowed = { eq: (column: string, value: unknown) => Narrowed; is: (column: string, value: null) => Narrowed;
        select: (columns: string) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> };
    const table = admin.from('trial_entitlements') as unknown as { delete: () => Narrowed };
    const { data, error } = await table.delete().eq('email', createdEmail.toLowerCase()).eq('updated_at', updatedAt).is('user_id', null).select('email');
    if (error || !Array.isArray(data) || data.length > 1) throw new Error(`cleanup trial_entitlements unowned delete failed (fail closed): ${error?.code ?? 'unknown'}`);
    return data.length;
}

/**
 * RESTART after Auth deletion (Sam, #1906 review). An earlier cleanup of this account claimed it, deleted it in Auth, then stopped
 * (crash, restart, or a failed step) before its save journal was cleared, so its secret is gone and the account can no longer be
 * read. The same run finishes the job: the database hands the claim a fresh secret only for the binding and address the claim was
 * made with (this run's own binding; a recovery run's validated original), then every residue readback runs as in the first
 * attempt, and the journal is cleared with the new secret. When no claim is left, nothing is deleted and only a zero readback
 * passes. A run naming another run's account, an unbound claim or a live account is refused by the database: nothing is deleted.
 */
async function finishAfterAuthDeletion(admin: AdminClient, uid: string, createdEmail: string, runOwnedPrefix: string,
    recovery: { originalBinding: RunBinding; dispatchSha: string; deleteAck: string } | undefined): Promise<string> {
    const email = createdEmail.toLowerCase();
    if (!email.startsWith(runOwnedPrefix)) throw new Error('cleanup_refused_non_run_owned_account (fail closed)');
    const mine = currentRunBinding();
    let binding: RunBinding | null = mine;
    if (recovery) {
        if (!recoveryAuthorityHolds(recovery, mine, createdEmail)) throw new Error('cleanup_run_binding_mismatch (fail closed)');
        if (!(await runAttemptsTerminal(recovery.originalBinding))) throw new Error('cleanup_recovery_eligibility_unproven (HOLD)');
        binding = recovery.originalBinding;
    }
    const secret = newSaveJournalSecret();
    const claim = await resumeSaveJournalCleanup(admin, uid, email, binding, secret);
    await proveRelationalResidueZero(admin, uid, email);
    if (claim === 'resumed') await clearDeletedAccountSaveJournal(admin, uid, secret);
    else await readbackSaveJournalZero(admin, uid);
    // Not prefixed RUN_OWNED_CLEANUP (that is the verdict line). Counts-only, like the take settlement line.
    console.log(`RUN_SAVE_JOURNAL_RESUME claim=${claim === 'resumed' ? 'resumed' : 'none'}`);
    writeCleanupVerdict('cleanup_verified', RESIDUE_CHECKS.length + 2);
    return uid;
}

export async function cleanupRunOwnedAccount(params: {
    admin: AdminClient | null;
    capturedUid: string;
    createdEmail: string;
    /** Email prefix this proof owns, e.g. 'retention-proof-'. Anything else is refused. */
    runOwnedPrefix: string;
    /** Only the separately SHA-acknowledged recovery path supplies the original, validated binding. */
    recovery?: { originalBinding: RunBinding; dispatchSha: string; deleteAck: string; minAgeMs: number;
        /**
         * Run 51804393186 (J1.a/J1.b), only from the reviewed single-target leg route with J1AB_RECOVERY_TARGET's protected pin:
         * the one take its ended run left active is discarded (never saved) before the guarded delete. See syntheticDiscardStoppedTake.
         */
        syntheticDiscard?: { accountDigest: string };
        /**
         * Asked right after this account's save journal is claimed and before anything is closed or deleted: are the open-claim
         * counts still what they were? Anything but `true` holds. See claimCountsUnchanged in rwtNightlyLegRecovery.ts.
         */
        claimCountsUnchanged?: () => Promise<boolean>;
        /**
         * Single-target nightly leg recovery only (rwtNightlyLegRecovery). Refuse before anything is written when the account
         * has a writer or its trial entitlement is not its own, and delete that entitlement only after the Auth deletion is
         * proven, and only while it is still the row read before any write, with no owner. A restart after the Auth deletion
         * has not read that row, so it deletes no entitlement and fails closed on the residue. Every other caller is unchanged.
         * Never together with `syntheticDiscard`, whose one take is still open here: that audited path is unchanged.
         */
        refuseBeforeWrite?: true };
    /** RWT synthetic journeys only: the harness's proof that every page that could write for this account has closed. */
    stoppedTakes?: StoppedTakeProof;
}): Promise<string> {
    const { admin, createdEmail, runOwnedPrefix } = params;
    let capturedUid = params.capturedUid;
    if (params.recovery?.refuseBeforeWrite && params.recovery.syntheticDiscard !== undefined) throw new Error('cleanup_recovery_options_conflict (fail closed)');

    if (!capturedUid && !createdEmail) {
        // Distinguish "nothing to clean" from "cleaned successfully" — collapsing them would let a run
        // that silently skipped signup report the same verdict as one that proved deletion.
        writeCleanupVerdict('cleanup_not_required', 0);
        return '';
    }
    if (!admin) throw new Error('cleanup requires admin client (fail closed)');

    // Signup can create the user before the in-page UID capture times out. Recover by EXACT-email,
    // unique-result admin lookup so the account is never orphaned; pagination/errors fail closed.
    if (!capturedUid) {
        capturedUid = await pollForRecoveryUid({
            listAllUsers: async () => {
                const all: Array<{ id?: string; email?: string | null }> = [];
                for (let p = 1; p <= 50; p++) {
                    const { data, error } = await admin.auth.admin.listUsers({ page: p, perPage: 200 });
                    if (error) throw new Error(`cleanup recovery listUsers failed (fail closed): ${error.code ?? 'unknown'}`);
                    const users = data?.users ?? [];
                    all.push(...users);
                    if (users.length < 200) break;                  // last page
                }
                return all;
            },
            sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
            createdEmailLower: createdEmail.toLowerCase(),
            runOwnedPrefix,
            maxAttempts: 12,
            delayMs: 5000,
        });
    }

    const { data: got, error: getErr } = await admin.auth.admin.getUserById(capturedUid);
    // Already deleted in Auth: the restart of a cleanup that got past the deletion (Sam, #1906). Only the documented not-found
    // answer leads here; any other read error still fails closed below.
    if (getErr && isNotFoundError(getErr as { status?: number; code?: string; message?: string })) {
        return finishAfterAuthDeletion(admin, capturedUid, createdEmail, runOwnedPrefix, params.recovery);
    }
    if (getErr) throw new Error(`cleanup getUserById failed (fail closed): ${getErr.message}`);
    const foundEmail = got?.user?.email?.toLowerCase() ?? '';
    // PRIVACY: reason codes only. A FAILING run is published to a public Actions log, so a thrown
    // message must never carry the run-owned uid or the generated email — the values are still used
    // internally for scoping, they are simply not printed.
    if (foundEmail !== createdEmail.toLowerCase()) throw new Error('cleanup_uid_email_disagreement (fail closed)');
    if (!foundEmail.startsWith(runOwnedPrefix)) throw new Error('cleanup_refused_non_run_owned_account (fail closed)');
    // PO option C: an account bound to a run (app_metadata.ct_run) is deleted only by that run. An unbound account (local run,
    // binding never written) keeps the UID/email identity above as its only proof.
    const ctRun = (got?.user as { app_metadata?: { ct_run?: Record<string, unknown> } } | null | undefined)?.app_metadata?.ct_run;
    const mine = currentRunBinding();
    if (params.recovery) {
        const { originalBinding: original } = params.recovery;
        // Recovery is a different authorized run, never a blanket foreign-run bypass. Revalidate the original
        // service-role binding against the fresh user read immediately before deletion. Ordinary teardown is unchanged.
        if (!recoveryAuthorityHolds(params.recovery, mine, createdEmail) || !sameRunBinding({ ct_run: ctRun }, original)) {
            throw new Error('cleanup_run_binding_mismatch (fail closed)');
        }
    } else if (ctRun !== undefined && (!mine || !sameRunBinding({ ct_run: ctRun }, mine))) {
        throw new Error('cleanup_run_binding_mismatch (fail closed)');
    }

    if (params.recovery) {
        const { originalBinding: original, minAgeMs } = params.recovery;
        // Age is not proof that another workflow version has stopped. Read both the exact owning
        // attempt and the latest attempt: a completed old attempt must not authorize deleting a rerun's account.
        // Public repository read, fixed API origin, no redirects or provider error text in the report.
        try {
            if (!Number.isFinite(minAgeMs) || minAgeMs < 135 * 60_000) throw new Error('age floor');
            if (!(await runAttemptsTerminal(original))) throw new Error('not terminal');
            // The listing and first lookup are not a mutation-time eligibility proof. Re-read after
            // GitHub I/O and refuse changed identity/binding, missing timestamps or newly fresh accounts.
            const { data: fresh, error } = await admin.auth.admin.getUserById(capturedUid);
            const user = fresh?.user as { email?: string; created_at?: string; app_metadata?: unknown } | null | undefined;
            const created = typeof user?.created_at === 'string' ? Date.parse(user.created_at) : Number.NaN;
            const now = Date.now();
            if (error || user?.email?.toLowerCase() !== createdEmail.toLowerCase()
                || !sameRunBinding(user?.app_metadata, original) || !Number.isFinite(created)
                || created > now || now - created < minAgeMs) throw new Error('account changed');
            // The synthetic discard is for exactly one account of one run: J1AB_RECOVERY_TARGET's binding, its exact address and
            // the protected pin of the audited id, re-checked here against the fresh id, never derived from it.
            if (params.recovery.syntheticDiscard !== undefined && !syntheticDiscardTargetHolds(params.recovery.syntheticDiscard,
                capturedUid, createdEmail, original)) throw new Error('not the pinned account');
        } catch {
            throw new Error('cleanup_recovery_eligibility_unproven (HOLD)');
        }
    }

    // Single-target leg recovery (opt-in): nothing has been written yet, and nothing is unless the account reads idle and its
    // trial entitlement is its own. The deletion guard below stays the authority at the mutation; this only refuses early.
    const refuseFirst = params.recovery?.refuseBeforeWrite === true;
    const ownEntitlement = refuseFirst ? await refuseRecoveryBeforeWrite(admin, capturedUid, createdEmail) : null;

    // #1643 save journal: make this run's ownership durable while the account (and its binding) still exists, before anything
    // is written. A refused claim stops here: nothing closed, pre-deleted or deleted. The run presents the binding it proved
    // above: the recovery path's original, this run's own for a bound account, none for an unbound one.
    const saveJournalSecret = newSaveJournalSecret();
    await claimSaveJournalCleanup(admin, capturedUid, params.recovery ? params.recovery.originalBinding : (ctRun !== undefined ? mine : null), saveJournalSecret);
    if (params.recovery?.claimCountsUnchanged !== undefined && (await params.recovery.claimCountsUnchanged().catch(() => false)) !== true) {
        throw new Error('cleanup_recovery_eligibility_unproven (HOLD)');
    }

    // Only an account bound to THIS run (never an unbound local one, never the recovery path) may have a take closed. A
    // caller that closes nothing only reads, to name a refused deletion: its read failing never blocks the deletion.
    let takes: TakeSettlement | null = null;
    if (params.recovery?.syntheticDiscard !== undefined) {
        takes = await syntheticDiscardStoppedTake(admin, capturedUid);
    } else if (params.stoppedTakes) {
        takes = await settleRunOwnedTakes(admin, capturedUid, { runBound: !params.recovery && ctRun !== undefined, stopped: params.stoppedTakes });
    } else {
        takes = await settleRunOwnedTakes(admin, capturedUid).catch(() => null);
    }
    if (takes) writeTakeSettlementLine(takes);

    // The opt-in path writes nothing the deletion guard could strand: its entitlement goes after the proven deletion instead.
    if (!refuseFirst) {
        for (const table of PRE_DELETE_TABLES) {
            const { error: preErr } = await admin.from(table).delete().eq('user_id', capturedUid);
            if (preErr) throw new Error(`cleanup ${table} pre-delete failed (fail closed): ${preErr.message}`);
        }
    }

    const { error: delErr } = await admin.auth.admin.deleteUser(capturedUid);
    if (delErr) {
        // Counts only: the guard's own error never reaches this client, so name what this cleanup saw and could not settle.
        if (takes && (takes.unsettleable > 0 || takes.leaseOnly > 0 || takes.notStopped > 0)) {
            throw new Error(`cleanup deleteUser blocked by an unsettled take (fail closed): unsettleable=${takes.unsettleable} lease_only=${takes.leaseOnly} not_stopped=${takes.notStopped}`);
        }
        throw new Error(`cleanup deleteUser failed (fail closed): ${delErr.message}`);
    }

    // Only the two documented forms prove the deletion (`authUserGoneVerdict`): the recognized not-found error, or an explicit
    // `data.user === null`. A malformed or missing answer is not a not-found (PM, on set-claim-bind: `after?.user ?? null` read
    // `{data: undefined, error: null}` as gone, and that unproven deletion fed the own wrapper's 42501 acceptance below).
    const afterRead: unknown = await admin.auth.admin.getUserById(capturedUid);
    const gone = authUserGoneVerdict(afterRead);
    if (gone.verdict === 'UNPROVEN' && gone.reason === 'auth_error_not_not_found') {
        const afterErr = (afterRead as { error: { message?: unknown } }).error;
        throw new Error(`post-delete verify returned a non-not-found error — deletion UNPROVEN (fail closed): ${String(afterErr?.message ?? '')}`);
    }
    if (gone.verdict === 'PRESENT') {
        expect((afterRead as { data: { user: unknown } }).data.user, 'auth user must be gone after cleanup (returned a user)').toBeNull();
    }
    if (gone.verdict !== 'PROVEN') throw new Error(`post-delete verify answer was not a proven not-found (${gone.verdict === 'UNPROVEN' ? gone.reason : 'present'}) — deletion UNPROVEN (fail closed)`);

    // w7-time §1b: what this cleanup itself has proven, for the one answer a sibling leg's run-wide sweep can cause (42501 on this
    // leg's own journal delete). The run is this run's binding only for an account bound to it (never unbound, never recovery).
    const journalScope: JournalDenialScope = { run: !params.recovery && ctRun !== undefined && mine ? canonicalRunKey(mine) : '',
        leg: createdEmail.toLowerCase(), ownerId: capturedUid, claimId: saveJournalClaimId(saveJournalSecret) };
    const journalDeletion: ProvenJournalOwnerDeletion = { ...journalScope, provenAt: proofClock() };

    // The row was this account's before anything was written and the deletion just left it without an owner: exactly one goes.
    // None means the address was signed up again in between (the row is someone else's, or was): nothing more is deleted.
    if (ownEntitlement !== null && await deleteUnownedTrialEntitlement(admin, createdEmail, ownEntitlement) !== 1) throw new Error('cleanup_entitlement_rebound (fail closed)');

    await proveRelationalResidueZero(admin, capturedUid, createdEmail);
    const journalResidue: JournalOwnerResidueRead = { run: journalScope.run, leg: journalScope.leg, ownerId: capturedUid, count: 0, readAt: proofClock() };

    // The deleted account's finished save-journal rows (no FK, so they outlive deleteUser): delete, then read back zero.
    await clearOwnDeletedAccountSaveJournal(admin, { scope: journalScope, deletion: journalDeletion, residue: journalResidue }, saveJournalSecret);

    // Emitted ONLY here — after auth deletion is proven and every residue readback returned zero.
    writeCleanupVerdict('cleanup_verified', RESIDUE_CHECKS.length + 2);

    // RESTART WITH NO ACCOUNT ID (Sam, #1906): an earlier process of THIS run may have died after deleting an account in Auth and
    // before clearing its save journal; its id died with it. This run's normal teardown finishes such leftovers by its own run
    // binding, after its own account is verified (so one stuck leftover never blocks this account's cleanup) and only for an
    // account bound to this run: never an unbound local run, never the recovery path (which finishes terminated runs itself).
    if (!params.recovery && ctRun !== undefined && mine) await finishRunSaveJournalCleanups(admin, mine, { acceptProvenSweepDenial: true });

    return capturedUid;
}
