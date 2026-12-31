/**
 * Single-target recovery of ONE nightly leg's run-owned Production account (Sam, 12-13, after J7.a of nightly run 49002004878
 * launched and was ended by the launcher's deadline with cleanup not run).
 *
 * The governed interrupted-run recovery (rwtInterruptedRunRecovery.ts) neither covers nor isolates this: it does not recognise
 * the adverse journeys' account label, and it works through every eligible account, feedback fence and save-journal claim of
 * every run. This route can remove at most ONE account: the one the reviewed target names
 * (tools/cloud-test/nightly/nightly-recovery-record.cjs NIGHTLY_LEG_RECOVERY_TARGET; no dispatch selector).
 *
 * Identity, not an address pattern. A delete needs exactly one listed account whose address is the leg's full synthetic address
 * for that run at the run-owned domain AND whose server-written `ct_run` binding is exactly that nightly run and attempt AND whose
 * id hashes to the pinned digest of the one account the owner audited, with an age past the floor. That digest is a protected
 * input (never source, logs or artifacts); without a well-formed one the route is unpinned and can only hold. Any address that
 * names this leg without that binding (or at another domain) is a near miss: HOLD, nothing touched. A unique, well-bound
 * account with any other id is not the audited one: HOLD. Other legs' accounts of the same run are counted and never touched.
 *
 * The deletion itself is the existing fail-closed `cleanupRunOwnedAccount` recovery path (authority bound to this dispatch's
 * SHA, the original run proven terminal, identity re-read immediately before the delete, Auth deletion and every residue
 * readback = 0). Afterwards the SAME id is read back as gone and the listing is read again.
 *
 * No false clear: `CLEARED` is returned only after one account was found, that account was deleted and the same identity was
 * proven gone. An empty first lookup is `NOTHING_FOUND`, never cleared; an incomplete listing or readback never clears.
 * Feedback fences and save-journal claims are READ only: any bound to this run cannot be attributed to one leg, so they HOLD.
 * That read must be complete: a missing function, an error, a malformed row or a claim it cannot attribute is unreadable, never
 * zero. When the delete acknowledgement was presented, only `CLEARED` passes the run (legRecoveryVerdict).
 * The report is content-safe: the public run id, attempt and leg, counts and a status. Never an account id or address.
 */
import { isNightlyRecoveryBinding } from '../../../tools/cloud-test/nightly/nightly-recovery-readback.cjs';
import { createHash } from 'node:crypto';
import { DEC25_CLEANUP_BASE_BYTES, DEC25_CLEANUP_BASE_SHA256 } from '../../../tools/cloud-test/nightly/nightly-recovery-converge.cjs';
import { J1AB_RECOVERY_TARGET, NIGHTLY_LEG_RECOVERY_TARGET, claimIsTarget, legAccountDigest, targetKey, type NightlyLegRecoveryTarget } from '../../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { isNotFoundError } from './proofAuthority';
import { sameRunBinding, type RunBinding } from './runBinding';
import { cleanupRunOwnedAccount, newSaveJournalSecret, readSaveJournalInventory, readbackSaveJournalZero, resumeSaveJournalCleanup, runAttemptsTerminal,
    type SaveJournalInventory } from './runOwnedCleanup';
import {
    MIN_AGE_MS, deletionDomain, listAuthUsersBounded, recoveryDeleteAck, type AdminLike, type AuthUserLike, type RunAttemptStateReader,
} from './rwtInterruptedRunRecovery';

const REPOSITORY = 'relativityE/speaksharp';
const NIGHTLY_WORKFLOW = `${REPOSITORY}/.github/workflows/nightly-node.yml@refs/heads/main`;
const SHA_RE = /^[0-9a-f]{40}$/;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The server-written binding every account of the target run carries (runBinding.ts), or null if the target is not a nightly run. */
export function nightlyLegBinding(target: NightlyLegRecoveryTarget = NIGHTLY_LEG_RECOVERY_TARGET): RunBinding | null {
    const binding: RunBinding = { repository: REPOSITORY, workflow: NIGHTLY_WORKFLOW, runId: target.runId, runAttempt: String(target.attempt), role: 'rwt-journey' };
    return isNightlyRecoveryBinding(binding) ? binding : null;
}

/** The prefix this leg's one account must carry; the cleanup refuses any address that does not start with it. */
export const legAccountPrefix = (target: NightlyLegRecoveryTarget = NIGHTLY_LEG_RECOVERY_TARGET): string => `rwt-journey-${target.accountLabel}-`;

/** The age floor can be raised, never lowered: anything below the governed recovery's floor, or not a number, is that floor. */
export const legAgeFloorMs = (ms?: number): number => (typeof ms === 'number' && Number.isFinite(ms) ? Math.max(ms, MIN_AGE_MS) : MIN_AGE_MS);

export type LegSelection =
    | { status: 'ONE'; account: { id: string; email: string }; otherLegs: number; nearMiss: number }
    | { status: 'NOTHING_FOUND' | 'HOLD_NO_DOMAIN' | 'HOLD_TARGET_INVALID' | 'HOLD_IDENTITY_UNPROVEN' | 'HOLD_AMBIGUOUS' | 'HOLD_IDENTITY_UNPINNED'
        | 'HOLD_IDENTITY_MISMATCH' | 'HOLD_NOT_ELIGIBLE'; otherLegs: number; nearMiss: number };

/**
 * Pure: the one account of the target leg in a COMPLETE listing, or why none may be touched. Ambiguity and near misses are
 * judged over the whole listing before any eligibility filter.
 */
export function selectNightlyLegTarget(users: readonly AuthUserLike[], p: {
    domain: string | null; nowMs: number;
    /** The protected pin: legAccountDigest() of the audited account's id. Anything but 64 lower-case hex characters is no pin. */
    accountDigest: string | null;
    minAgeMs?: number; target?: NightlyLegRecoveryTarget;
}): LegSelection {
    const target = p.target ?? NIGHTLY_LEG_RECOVERY_TARGET;
    const minAgeMs = legAgeFloorMs(p.minAgeMs);
    const binding = nightlyLegBinding(target);
    if (!binding || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target.accountLabel)) return { status: 'HOLD_TARGET_INVALID', otherLegs: 0, nearMiss: 0 };
    const pin = typeof p.accountDigest === 'string' && /^[a-f0-9]{64}$/.test(p.accountDigest) ? p.accountDigest : null;
    const domain = deletionDomain(p.domain);
    if (!domain) return { status: 'HOLD_NO_DOMAIN', otherLegs: 0, nearMiss: 0 };
    const local = `rwt-journey-${escapeRe(target.accountLabel)}-\\d{13}-${escapeRe(target.runId)}`;
    const exact = new RegExp(`^${local}@${escapeRe(domain)}$`);
    const legLocal = new RegExp(`^${local}$`);
    const lower = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '');
    const candidates: AuthUserLike[] = [];
    let otherLegs = 0;
    let nearMiss = 0;
    for (const user of users) {
        const email = lower(user.email);
        const bound = sameRunBinding(user.app_metadata, binding);
        if (exact.test(email) && bound) candidates.push(user);
        // This leg's address for this run without the run's binding, or at another domain: identity is not proven.
        else if (legLocal.test(email.split('@')[0] ?? '')) nearMiss += 1;
        else if (bound) otherLegs += 1;
    }
    if (nearMiss > 0) return { status: 'HOLD_IDENTITY_UNPROVEN', otherLegs, nearMiss };
    if (candidates.length === 0) return { status: 'NOTHING_FOUND', otherLegs, nearMiss };
    if (candidates.length > 1) return { status: 'HOLD_AMBIGUOUS', otherLegs, nearMiss };
    const [user] = candidates;
    const id = typeof user.id === 'string' ? user.id : '';
    const email = lower(user.email);
    // The same id on any other row is ambiguous: refuse rather than guess. (A second row with this address is already a
    // second candidate or a near miss above.)
    if (users.filter((u) => lower(u.id) === id.toLowerCase()).length !== 1) return { status: 'HOLD_AMBIGUOUS', otherLegs, nearMiss };
    // The protected binding: this must be the one account the owner audited, not merely the only one that fits. A malformed id
    // has no digest, so it can never match.
    if (pin === null) return { status: 'HOLD_IDENTITY_UNPINNED', otherLegs, nearMiss };
    if (legAccountDigest(id, target) !== pin) return { status: 'HOLD_IDENTITY_MISMATCH', otherLegs, nearMiss };
    const created = typeof user.created_at === 'string' ? Date.parse(user.created_at) : Number.NaN;
    // A creation time in the future has a negative age, so the floor refuses it too.
    if (!Number.isFinite(created) || p.nowMs - created < minAgeMs) {
        return { status: 'HOLD_NOT_ELIGIBLE', otherLegs, nearMiss };
    }
    return { status: 'ONE', account: { id, email }, otherLegs, nearMiss };
}

export type LegRecoveryStatus = Exclude<LegSelection['status'], 'ONE'> | 'HOLD_CLAIM_MISMATCH' | 'HOLD_INCOMPLETE_LISTING'
    | 'HOLD_RUN_RESIDUE' | 'HOLD_RESIDUE_UNREADABLE' | 'HOLD_NO_ACK' | 'HOLD_ACTIVE_RUN' | 'HOLD_WRITER_UNSETTLED' | 'HOLD_RECOVERY_ELIGIBILITY' | 'HOLD_CLEANUP_RECORD_MISMATCH' | 'FAILED'
    | 'DELETED_READBACK_UNPROVEN' | 'CLEARED';

/**
 * Counts and a status only. `remaining` is null until the post-delete readback has actually measured it. `mode` is `delete`
 * whenever an acknowledgement was presented, whether or not it was accepted. `residueReason` is set only when the cleanup
 * check itself could not be read (see RESIDUE_REASONS); it is null for every other outcome.
 */
export interface LegRecoveryReport {
    status: LegRecoveryStatus; mode: 'delete' | 'detect'; runId: string; attempt: number; leg: string;
    scanned: number; found: number; deleted: number; remaining: number | null; otherLegs: number; nearMiss: number;
    residueReason: ResidueReason | null;
}

/**
 * Why the cleanup check was unreadable: WHICH read failed, in the order the reads are made, and nothing about what it
 * returned. Run 49170302021 held on this check without saying which, and no outside query could prove it afterwards. Every
 * value is a literal chosen here; none is ever built from a database answer, an error message or a row.
 *   fences_error       the fence list could not be called, threw, or answered with an error
 *   fences_absent      the fence list function is not available to this caller (PGRST202)
 *   fence_shape        the fence answer is not a list of rows
 *   fence_binding      an unresolved fence is not bound to a complete run
 *   journal_absent     the save-journal inventory function is not available to this caller (PGRST202)
 *   journal_incomplete the save-journal inventory was refused as too large, or does not prove it is complete
 *   journal_error      the save-journal inventory failed any other way
 *   journal_binding    the inventory lists a run that is not a complete run binding
 *   live_claims        before the delete, an open save claim sits on a live account, which the inventory cannot attribute
 * An `_absent` reason means the API did not expose the function to this caller. It is not proof that a migration is missing.
 */
export const RESIDUE_REASONS = Object.freeze(['fences_error', 'fences_absent', 'fence_shape', 'fence_binding',
    'journal_absent', 'journal_incomplete', 'journal_error', 'journal_binding', 'live_claims'] as const);
export type ResidueReason = typeof RESIDUE_REASONS[number];

export interface LegRecoveryAdmin extends AdminLike {
    auth: AdminLike['auth'] & { admin: AdminLike['auth']['admin'] & {
        getUserById: (id: string) => Promise<{ data: { user?: unknown } | null; error: { status?: number; code?: string; message?: string } | null }>;
    } };
}

type Cleanup = typeof cleanupRunOwnedAccount;
type RunResidue = { state: 'none' | 'present'; inventory?: SaveJournalInventory } | { state: 'unreadable'; reason: ResidueReason };
const unreadable = (reason: ResidueReason): RunResidue => ({ state: 'unreadable', reason });
const FENCES_FN = 'list_unresolved_rwt_feedback_fences_v1';
const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const BINDING_KEYS = ['repository', 'workflow', 'runId', 'runAttempt', 'role'] as const;
/** Exactly a run binding: those five keys and no other, each a non-empty string. `{}`, a partial or an extended object is not one. */
const isCompleteBinding = (v: unknown): boolean => isRow(v) && Object.keys(v).length === BINDING_KEYS.length
    && BINDING_KEYS.every((key) => typeof v[key] === 'string' && v[key] !== '');

/**
 * READ only, and complete or nothing: is any unresolved feedback fence or open save-journal claim bound to exactly this run?
 * Fences are listed with no age filter. A missing function, any error, an answer that is not a list, or a row whose binding is
 * not a complete run binding (`{}` could never equal this run and would read as zero) is `unreadable`, never zero; so is a
 * journal inventory that is absent, incomplete or malformed, or that lists a run under an incomplete binding. The inventory names the
 * run only for claims of deleted accounts, so before the delete any claim on a live account is unattributable: unreadable too.
 * After the delete the target is no longer live, so a claim of its own would be listed under its run.
 */
async function readRunResidue(admin: LegRecoveryAdmin, binding: RunBinding, phase: 'before' | 'after', ownLiveClaim = false): Promise<RunResidue> {
    if (typeof admin.rpc !== 'function') return unreadable('fences_error');
    let fences: { data: unknown; error: unknown };
    try {
        fences = await admin.rpc(FENCES_FN, { p_min_age_seconds: 0 }) as typeof fences;
    } catch {
        return unreadable('fences_error');
    }
    if (!isRow(fences)) return unreadable('fence_shape');
    if (fences.error) return unreadable(isRow(fences.error) && fences.error.code === 'PGRST202' ? 'fences_absent' : 'fences_error');
    if (!Array.isArray(fences.data) || !fences.data.every(isRow)) return unreadable('fence_shape');
    if (!fences.data.every((row) => isCompleteBinding(row.binding))) return unreadable('fence_binding');
    const journal = await readSaveJournalInventory(admin as never, 0);
    if (journal.status !== 'ok') return unreadable(journal.status === 'absent' ? 'journal_absent' : journal.status === 'incomplete' ? 'journal_incomplete' : 'journal_error');
    if (!journal.inventory.runs.every((run) => isCompleteBinding(run.binding))) return unreadable('journal_binding');
    if ((fences.data as Array<{ binding: unknown }>).some((row) => sameRunBinding({ ct_run: row.binding }, binding))
        || journal.inventory.runs.some((run) => sameRunBinding({ ct_run: run.binding }, binding))) return { state: 'present' };
    // The stopped-take target's own account is still live before the delete and holds its ended cleanup's claim, so at least one
    // live claim. The count is database-wide: other accounts may hold claims too (run 51854870996 found one), so it never says
    // whose they are. The cleanup's own claim proves the target's before anything is deleted, targetClaimIsGone proves it gone after.
    if (ownLiveClaim && phase === 'before') return journal.inventory.live >= 1 ? { state: 'none', inventory: journal.inventory } : unreadable('live_claims');
    if (ownLiveClaim) return { state: 'none' };
    return phase === 'before' && journal.inventory.live !== 0 ? unreadable('live_claims') : { state: 'none' };
}

/**
 * A cross-check, not the ownership proof. The proof is the claim the cleanup has just made: the database accepts it only for the
 * exact account under that account's own run binding, and keeps one claim per account. Here every count must still be what it was,
 * as it is when the target already held its claim, which is what the audit found. A changed count holds before anything is closed
 * or deleted. Counts are database-wide, so an unrelated claim going away at that moment could hide a missing one.
 */
async function claimCountsUnchanged(admin: LegRecoveryAdmin, before: SaveJournalInventory | undefined): Promise<boolean> {
    if (!before || before.live < 1) return false;
    const now = await readSaveJournalInventory(admin as never, 0);
    return now.status === 'ok' && now.inventory.live === before.live && now.inventory.claims === before.claims && now.inventory.unbound === before.unbound;
}

/**
 * After the delete, for the exact target only: the database holds no claim for this account, address and run binding, and no
 * save-journal row. Other accounts' claims are neither counted nor touched. A claim that is still there is `false`; a read that
 * fails throws, and the caller reports the readback as unproven.
 */
async function targetClaimIsGone(admin: LegRecoveryAdmin, id: string, email: string, binding: RunBinding): Promise<boolean> {
    if (await resumeSaveJournalCleanup(admin as never, id, email, binding, newSaveJournalSecret()) !== 'no_claim') return false;
    await readbackSaveJournalZero(admin as never, id);
    return true;
}

/**
 * Whether the selected owner's writer has settled: `settled` only on exact, owner-bound, server-side proof that no writer can
 * still land work (a terminal or fenced settlement); `active` when its server state shows a writer still open; `unverifiable`
 * otherwise.
 */
export type WriterSettlement = 'settled' | 'active' | 'unverifiable' | 'closable';
export type WriterSettlementReader = (owner: { id: string; binding: RunBinding }) => Promise<WriterSettlement>;
const TERMINAL_TAKE = new Set(['completed', 'failed']);

/**
 * The default settlement reader (Sam, 12-16): DENY BY DEFAULT. J7.c's receipt said `writer_active`, which covers a held recording
 * lease or a nonterminal take. Journal and fence zero, two quiet reads and workflow completion are each necessary at most, never
 * proof that no writer can still land work, and no reviewed owner-bound terminal or fenced-settlement source exists yet. So this
 * reads the owner's leases and takes only to tell `active` apart; it never answers `settled`. A delete therefore holds
 * (HOLD_WRITER_UNSETTLED) until a reviewed proof source replaces this reader. Read only.
 */
export function ownerWriterSettlement(admin: object): WriterSettlementReader {
    return async ({ id }) => {
        try {
            const from = (admin as { from?: unknown }).from as ((table: string) => { select: (c: string) => { eq: (k: string, v: string) => Promise<{ data: unknown; error: unknown }> } }) | undefined;
            if (typeof from !== 'function') return 'unverifiable';
            const leases = await from.call(admin, 'active_recording_lease').select('lease_id').eq('user_id', id);
            if (leases.error || !Array.isArray(leases.data)) return 'unverifiable';
            if (leases.data.length !== 0) return 'active';
            const takes = await from.call(admin, 'sessions').select('id,status').eq('user_id', id);
            if (takes.error || !Array.isArray(takes.data) || !takes.data.every((r) => isRow(r) && typeof r.status === 'string')) return 'unverifiable';
            if ((takes.data as Array<{ status: string }>).some((r) => !TERMINAL_TAKE.has(r.status))) return 'active';
            return 'unverifiable';
        } catch {
            return 'unverifiable';
        }
    };
}

/**
 * The reader for a target whose ended run left ONE stopped take (J1AB_RECOVERY_TARGET only). Read only, counts only. It never
 * answers `settled`: `closable` means no recording lease is held and exactly one take is still `active`, anchored to its lease
 * or fence, with every other take terminal. That is the one shape the recovery cleanup may close as a synthetic discard, after
 * it has proven the original attempt ended and no writer after that end. A held lease is `active`; anything else `unverifiable`.
 */
export function stoppedTakeSettlement(admin: object): WriterSettlementReader {
    return async ({ id }) => {
        try {
            const from = (admin as { from?: unknown }).from as ((table: string) => { select: (c: string) => { eq: (k: string, v: string) => Promise<{ data: unknown; error: unknown }> } }) | undefined;
            if (typeof from !== 'function') return 'unverifiable';
            const leases = await from.call(admin, 'active_recording_lease').select('lease_id').eq('user_id', id);
            if (leases.error || !Array.isArray(leases.data)) return 'unverifiable';
            if (leases.data.length !== 0) return 'active';
            const takes = await from.call(admin, 'sessions').select('id,status,lease_id,recording_fenced_at').eq('user_id', id);
            if (takes.error || !Array.isArray(takes.data) || !takes.data.every((r) => isRow(r) && typeof r.status === 'string')) return 'unverifiable';
            const rows = takes.data as Array<{ status: string; lease_id?: unknown; recording_fenced_at?: unknown }>;
            const open = rows.filter((r) => !TERMINAL_TAKE.has(r.status));
            const anchored = (r: { lease_id?: unknown; recording_fenced_at?: unknown }) =>
                (typeof r.lease_id === 'string' && r.lease_id !== '') || (typeof r.recording_fenced_at === 'string' && r.recording_fenced_at !== '');
            return open.length === 1 && open[0].status === 'active' && anchored(open[0]) ? 'closable' : 'unverifiable';
        } catch {
            return 'unverifiable';
        }
    };
}

/**
 * Detect, then (only with the delete acknowledgement bound to `sha`) remove the one target account and prove it gone. The
 * caller runs `recoveryAuthority` and reads `claim` from the state ref first, before any credential exists.
 */
export async function recoverNightlyLeg(params: {
    admin: LegRecoveryAdmin; nowMs: number; ack: string; sha: string; domain: string | null;
    /** The slot claim as read from the nightly state ref; it must be exactly the pinned target's occurrence. */
    claim: unknown;
    /** The protected pin of the audited account (see selectNightlyLegTarget). Never logged or reported. */
    accountDigest: string | null;
    target?: NightlyLegRecoveryTarget; cleanup?: Cleanup; runState?: RunAttemptStateReader; minAgeMs?: number; perPage?: number; maxPages?: number;
    /** Proof the selected owner's writer has settled. Defaults to ownerWriterSettlement, which never answers `settled`. */
    writerSettlement?: WriterSettlementReader;
    /** The stored cleanup record's exact text from the state ref (stopped-take target only); defaults to the public read. */
    storedCleanup?: (target: NightlyLegRecoveryTarget) => Promise<unknown>;
}): Promise<LegRecoveryReport> {
    const target = params.target ?? NIGHTLY_LEG_RECOVERY_TARGET;
    const minAgeMs = legAgeFloorMs(params.minAgeMs);
    const mode = params.ack === '' ? 'detect' : 'delete';
    const counts = { scanned: 0, found: 0, deleted: 0, remaining: null as number | null, otherLegs: 0, nearMiss: 0 };
    const report = (status: LegRecoveryStatus, residueReason: ResidueReason | null = null): LegRecoveryReport =>
        ({ status, mode, runId: target.runId, attempt: target.attempt, leg: target.leg, ...counts, residueReason });

    if (!claimIsTarget(params.claim, target)) return report('HOLD_CLAIM_MISMATCH');
    const binding = nightlyLegBinding(target);
    if (!binding) return report('HOLD_TARGET_INVALID');

    const first = await listAuthUsersBounded(params.admin, params.perPage, params.maxPages);
    counts.scanned = first.users.length;
    if (!first.complete) return report('HOLD_INCOMPLETE_LISTING');
    const selected = selectNightlyLegTarget(first.users, { domain: params.domain, nowMs: params.nowMs, accountDigest: params.accountDigest, minAgeMs, target });
    counts.otherLegs = selected.otherLegs; counts.nearMiss = selected.nearMiss;
    if (selected.status !== 'ONE') return report(selected.status);
    counts.found = 1;

    // Nothing of this run that cannot be attributed to this one leg is finished here: it holds for the governed recovery.
    const stoppedTake = target.stoppedTake === 'synthetic-discard';
    // A stopped-take target goes on only when no other account of the run is live, so no other live claim can be this run's.
    if (stoppedTake && selected.otherLegs !== 0) return report('HOLD_RUN_RESIDUE');
    const before = await readRunResidue(params.admin, binding, 'before', stoppedTake);
    if (before.state === 'unreadable') return report('HOLD_RESIDUE_UNREADABLE', before.reason);
    if (before.state === 'present') return report('HOLD_RUN_RESIDUE');

    if (!SHA_RE.test(params.sha) || params.ack !== recoveryDeleteAck(params.sha)) return report('HOLD_NO_ACK');
    const runState: RunAttemptStateReader = params.runState ?? (async (b) => (await runAttemptsTerminal(b) ? 'terminal' : 'unverifiable'));
    if (await runState(binding) !== 'terminal') return report('HOLD_ACTIVE_RUN');

    const { id, email } = selected.account;
    // Fail closed before the cleanup claims its journal or deletes anything: only exact proof that this owner's writer has
    // settled lets the delete go on. Anything else, including a reader that throws or answers off the list, holds.
    let settlement: unknown;
    try {
        settlement = await (params.writerSettlement ?? (stoppedTake ? stoppedTakeSettlement(params.admin) : ownerWriterSettlement(params.admin)))({ id, binding });
    } catch {
        settlement = 'unverifiable';
    }
    // `closable` counts only for the stopped-take target, and only through the cleanup's own synthetic discard below.
    const syntheticDiscard = stoppedTake && settlement === 'closable';
    if (settlement !== 'settled' && !syntheticDiscard) return report('HOLD_WRITER_UNSETTLED');
    // Immediately before anything destructive: the run's stored cleanup record must still be exactly the pinned base bytes.
    if (stoppedTake) {
        let stored: unknown = null;
        try { stored = await (params.storedCleanup ?? ((t) => readNightlyCleanupRecord(fetch, t)))(target); } catch { stored = null; }
        if (!storedCleanupIsPinned(stored, target)) return report('HOLD_CLEANUP_RECORD_MISMATCH');
    }
    try {
        await (params.cleanup ?? cleanupRunOwnedAccount)({ admin: params.admin as never, capturedUid: id, createdEmail: email, runOwnedPrefix: legAccountPrefix(target),
            recovery: { originalBinding: binding, dispatchSha: params.sha, deleteAck: params.ack, minAgeMs,
                ...(stoppedTake ? { claimCountsUnchanged: () => claimCountsUnchanged(params.admin, before.inventory) } : {}),
                ...(syntheticDiscard ? { syntheticDiscard: { accountDigest: params.accountDigest as string } } : { refuseBeforeWrite: true as const }) } });
    } catch (error) {
        return report(error instanceof Error && error.message === 'cleanup_recovery_eligibility_unproven (HOLD)' ? 'HOLD_RECOVERY_ELIGIBILITY' : 'FAILED');
    }
    counts.deleted = 1;

    // Zero readback of the SAME identity. The cleanup already proved the Auth deletion and every relational residue = 0 for
    // this id (it throws otherwise); this is the route's own independent read. Anything short of proof is not a clear.
    try {
        const { data, error } = await params.admin.auth.admin.getUserById(id);
        if (!error && data?.user) { counts.remaining = 1; return report('FAILED'); }
        // Only the documented not-found answer proves the id is gone; a null user or any other error proves nothing.
        if (!error || !isNotFoundError(error)) return report('DELETED_READBACK_UNPROVEN');
        const after = await listAuthUsersBounded(params.admin, params.perPage, params.maxPages);
        if (!after.complete) return report('DELETED_READBACK_UNPROVEN');
        const again = selectNightlyLegTarget(after.users, { domain: params.domain, nowMs: params.nowMs, accountDigest: params.accountDigest, minAgeMs, target });
        const sameIdentity = after.users.filter((u) => (typeof u.id === 'string' && u.id.toLowerCase() === id.toLowerCase())
            || (typeof u.email === 'string' && u.email.toLowerCase() === email)).length;
        const remaining = sameIdentity + (again.status === 'NOTHING_FOUND' ? 0 : 1) + again.nearMiss;
        if (remaining !== 0) { counts.remaining = remaining; return report('FAILED'); }
        const residue = await readRunResidue(params.admin, binding, 'after', stoppedTake);
        if (residue.state === 'present') { counts.remaining = 1; return report('FAILED'); }
        if (residue.state === 'unreadable') return report('DELETED_READBACK_UNPROVEN', residue.reason);
        if (stoppedTake && !(await targetClaimIsGone(params.admin, id, email, binding))) { counts.remaining = 1; return report('FAILED'); }
        counts.remaining = 0;
    } catch {
        return report('DELETED_READBACK_UNPROVEN');
    }
    return report('CLEARED');
}

/**
 * What the operator's run shows. With the delete acknowledgement presented, only a proven clear passes: a hold, an empty lookup
 * or an unproven readback is NOT a recovery and must not look like one. Without it the run only detects, so a hold is an outcome.
 */
export function legRecoveryVerdict(r: LegRecoveryReport): { ok: boolean; message: string } {
    const cleared = r.status === 'CLEARED' && r.found === 1 && r.deleted === 1 && r.remaining === 0;
    if (r.mode === 'delete') {
        return cleared ? { ok: true, message: 'recovered: one account deleted and proven gone' }
            : { ok: false, message: `NOT RECOVERED (status=${r.status}): nothing was proven cleared; no recovery record may be written` };
    }
    const failed = r.status === 'FAILED' || r.status === 'DELETED_READBACK_UNPROVEN' || r.status === 'CLEARED' || r.deleted !== 0;
    return failed ? { ok: false, message: `detect-only run reported ${r.status}` } : { ok: true, message: `detect only (status=${r.status}): nothing was deleted` };
}

/**
 * Whether the entry point may go on once its authority and claim checks have passed. Without both credentials a detect-only
 * run has nothing to read and is skipped; a run that presented the accepted delete acknowledgement FAILS, so an acknowledged
 * recovery that removed nothing can never end as a skipped (non-failing) run. Takes presence only, never a value.
 */
export function legCredentialVerdict(p: { deleteAuthorized: boolean; hasUrl: boolean; hasServiceRole: boolean }): { action: 'run' | 'skip' | 'fail'; message: string } {
    if (p.hasUrl === true && p.hasServiceRole === true) return { action: 'run', message: 'credentials configured' };
    return p.deleteAuthorized === false
        ? { action: 'skip', message: 'HOLD: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured for this detect-only run' }
        : { action: 'fail', message: 'NOT RECOVERED: the delete was acknowledged but SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured; nothing was read or removed' };
}

/**
 * Run 51804393186's J1 recovery (nightly-j1-recovery.live.spec.ts) may go on only with the SHA-bound delete acknowledgement, its
 * own protected single-target pin (64 lower-case hex characters, never either existing leg pin), the state writer's report file
 * and both credentials. Anything missing refuses before the claim read, any client or any credential use. There is no detect
 * mode. Takes presence and the pin's shape only; never echoes a value.
 */
export function j1abRecoveryInput(p: { authorityOk: boolean; deleteAuthorized: boolean; pin: unknown; reportFile: unknown; hasUrl: boolean; hasServiceRole: boolean }):
    { ok: true; pin: string; reportFile: string } | { ok: false; message: string } {
    const refuse = (why: string) => ({ ok: false as const, message: `HOLD: J1 recovery ${why}; no credential was used` });
    if (p.authorityOk !== true) return refuse('authority refused');
    if (p.deleteAuthorized !== true) return refuse('needs the delete acknowledgement bound to this commit');
    if (typeof p.pin !== 'string' || !/^[a-f0-9]{64}$/.test(p.pin)) return refuse('protected single-target pin missing or malformed');
    if (typeof p.reportFile !== 'string' || p.reportFile === '') return refuse('report file for the state writer missing');
    if (p.hasUrl !== true || p.hasServiceRole !== true) return refuse('credentials missing');
    return { ok: true, pin: p.pin, reportFile: p.reportFile };
}

/** The content-free 8-key report the protected state writer takes (nightly-recovery-converge-cli.cjs REPORT_KEYS), and nothing more. */
export const stateWriterReport = (r: LegRecoveryReport) => ({ attempt: r.attempt, deleted: r.deleted, found: r.found, leg: r.leg, mode: r.mode,
    remaining: r.remaining, runId: r.runId, status: r.status });

/**
 * The one J7.c pin repair (20261217140000): an acknowledged delete sends the shared leg pin ONLY as the repair's `from` (the
 * known wrong pin); the database derives the corrected pin itself, so the shared value is never the delete-mode pin. A missing
 * or malformed `from` refuses before any client or collector call. Values are never echoed.
 */
export function j7cRepairInput(p: { shared: unknown }): { ok: true; repinFrom: string } | { ok: false; message: string } {
    if (typeof p.shared !== 'string' || !/^[0-9a-f]{64}$/.test(p.shared)) {
        return { ok: false, message: 'NOT RECOVERED: the delete was acknowledged but the J7.c repair input (the known wrong pin) is not configured; nothing was read or removed' };
    }
    return { ok: true, repinFrom: p.shared };
}

/**
 * The one content-safe line a run prints. `residue_reason` is one of RESIDUE_REASONS, `not_applicable` when the cleanup check
 * was readable or never reached, and `invalid` for anything else: a value outside the fixed list is never echoed.
 */
export function legRecoveryReportLine(r: LegRecoveryReport): string {
    const reason = r.residueReason === null ? 'not_applicable' : (RESIDUE_REASONS as readonly unknown[]).includes(r.residueReason) ? r.residueReason : 'invalid';
    return `NIGHTLY_LEG_RECOVERY mode=${r.mode} status=${r.status} run=${r.runId} attempt=${r.attempt} leg=${r.leg} scanned=${r.scanned} found=${r.found} `
        + `deleted=${r.deleted} remaining=${r.remaining ?? 'unmeasured'} other_legs=${r.otherLegs} near_miss=${r.nearMiss} residue_reason=${reason}`;
}

const STATE_REF = 'nightly-regression-state';
const MAX_CLAIM_BYTES = 8192;

/**
 * Read-only, credential-free: the slot claim of the target's occurrence from the public nightly state ref (fixed API origin,
 * no redirects, bounded size), under the target's own key only (a manual run's run key, never the date key). Null on any
 * doubt, which the caller treats as a mismatch.
 */
export async function readNightlyClaim(fetchImpl: typeof fetch = fetch, target: NightlyLegRecoveryTarget = NIGHTLY_LEG_RECOVERY_TARGET): Promise<unknown> {
    try {
        const key = targetKey(target);
        if (key === null) return null;
        const response = await fetchImpl(`https://api.github.com/repos/${REPOSITORY}/contents/occurrence/${key}.json?ref=${STATE_REF}`,
            { headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (!response.ok) return null;
        const file = await response.json() as { type?: unknown; encoding?: unknown; size?: unknown; content?: unknown };
        if (file?.type !== 'file' || file.encoding !== 'base64' || !Number.isSafeInteger(file.size) || (file.size as number) < 1
            || (file.size as number) > MAX_CLAIM_BYTES || typeof file.content !== 'string' || file.content.length > MAX_CLAIM_BYTES * 2) return null;
        const bytes = Buffer.from(file.content, 'base64');
        if (bytes.length !== file.size) return null;
        const claim: unknown = JSON.parse(bytes.toString('utf8'));
        return claim && typeof claim === 'object' && !Array.isArray(claim) ? claim : null;
    } catch {
        return null;
    }
}

/**
 * Read-only, credential-free: the exact text of the target's stored cleanup record on the public nightly state ref (fixed API
 * origin, no redirects, bounded size), under the target's own key only. Null on any doubt, which the caller treats as a mismatch.
 */
export async function readNightlyCleanupRecord(fetchImpl: typeof fetch = fetch, target: NightlyLegRecoveryTarget = NIGHTLY_LEG_RECOVERY_TARGET): Promise<string | null> {
    try {
        const key = targetKey(target);
        if (key === null) return null;
        const response = await fetchImpl(`https://api.github.com/repos/${REPOSITORY}/contents/cleanup/${key}.json?ref=${STATE_REF}`,
            { headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (!response.ok) return null;
        const file = await response.json() as { type?: unknown; encoding?: unknown; size?: unknown; content?: unknown };
        if (file?.type !== 'file' || file.encoding !== 'base64' || !Number.isSafeInteger(file.size) || (file.size as number) < 1
            || (file.size as number) > MAX_CLAIM_BYTES || typeof file.content !== 'string' || file.content.length > MAX_CLAIM_BYTES * 2) return null;
        const bytes = Buffer.from(file.content, 'base64');
        return bytes.length === file.size ? bytes.toString('utf8') : null;
    } catch {
        return null;
    }
}

/** The stored cleanup record is byte-for-byte the pinned base of the J1 target (DEC25_CLEANUP_BASE_BYTES, by SHA-256). Pure. */
export function storedCleanupIsPinned(stored: unknown, target: NightlyLegRecoveryTarget): boolean {
    return target?.stoppedTake === 'synthetic-discard' && targetKey(target) === targetKey(J1AB_RECOVERY_TARGET) && target.leg === J1AB_RECOVERY_TARGET.leg
        && typeof stored === 'string'
        && createHash('sha256').update(stored, 'utf8').digest('hex') === DEC25_CLEANUP_BASE_SHA256 && stored === DEC25_CLEANUP_BASE_BYTES;
}
