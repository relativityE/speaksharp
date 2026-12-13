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
 * for that run at the run-owned domain AND whose server-written `ct_run` binding is exactly that nightly run and attempt, with a
 * well-formed id and an age past the floor. Any address that names this leg without that binding (or the reverse at another
 * domain) is a near miss: HOLD, nothing touched. Other legs' accounts of the same run are counted and never touched.
 *
 * The deletion itself is the existing fail-closed `cleanupRunOwnedAccount` recovery path (authority bound to this dispatch's
 * SHA, the original run proven terminal, identity re-read immediately before the delete, Auth deletion and every residue
 * readback = 0). Afterwards the SAME id is read back as gone and the listing is read again.
 *
 * No false clear: `CLEARED` is returned only after one account was found, that account was deleted and the same identity was
 * proven gone. An empty first lookup is `NOTHING_FOUND`, never cleared; an incomplete listing or readback never clears.
 * Feedback fences and save-journal claims are READ only: any bound to this run cannot be attributed to one leg, so they HOLD.
 * The report is content-safe: the public run id, attempt and leg, counts and a status. Never an account id or address.
 */
import { isNightlyRecoveryBinding } from '../../../tools/cloud-test/nightly/nightly-recovery-readback.cjs';
import { NIGHTLY_LEG_RECOVERY_TARGET, claimIsTarget, type NightlyLegRecoveryTarget } from '../../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { isNotFoundError } from './proofAuthority';
import { sameRunBinding, type RunBinding } from './runBinding';
import { cleanupRunOwnedAccount, readSaveJournalInventory, runAttemptsTerminal } from './runOwnedCleanup';
import {
    MIN_AGE_MS, deletionDomain, listAuthUsersBounded, recoveryDeleteAck, type AdminLike, type AuthUserLike, type RunAttemptStateReader,
} from './rwtInterruptedRunRecovery';

const REPOSITORY = 'relativityE/speaksharp';
const NIGHTLY_WORKFLOW = `${REPOSITORY}/.github/workflows/nightly-node.yml@refs/heads/main`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    | { status: 'NOTHING_FOUND' | 'HOLD_NO_DOMAIN' | 'HOLD_TARGET_INVALID' | 'HOLD_IDENTITY_UNPROVEN' | 'HOLD_AMBIGUOUS' | 'HOLD_NOT_ELIGIBLE'; otherLegs: number; nearMiss: number };

/**
 * Pure: the one account of the target leg in a COMPLETE listing, or why none may be touched. Ambiguity and near misses are
 * judged over the whole listing before any eligibility filter.
 */
export function selectNightlyLegTarget(users: readonly AuthUserLike[], p: { domain: string | null; nowMs: number; minAgeMs?: number; target?: NightlyLegRecoveryTarget }): LegSelection {
    const target = p.target ?? NIGHTLY_LEG_RECOVERY_TARGET;
    const minAgeMs = legAgeFloorMs(p.minAgeMs);
    const binding = nightlyLegBinding(target);
    if (!binding || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target.accountLabel)) return { status: 'HOLD_TARGET_INVALID', otherLegs: 0, nearMiss: 0 };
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
    const created = typeof user.created_at === 'string' ? Date.parse(user.created_at) : Number.NaN;
    // A creation time in the future has a negative age, so the floor refuses it too.
    if (!UUID_RE.test(id) || !Number.isFinite(created) || p.nowMs - created < minAgeMs) {
        return { status: 'HOLD_NOT_ELIGIBLE', otherLegs, nearMiss };
    }
    return { status: 'ONE', account: { id, email }, otherLegs, nearMiss };
}

export type LegRecoveryStatus = Exclude<LegSelection['status'], 'ONE'> | 'HOLD_CLAIM_MISMATCH' | 'HOLD_INCOMPLETE_LISTING'
    | 'HOLD_RUN_RESIDUE' | 'HOLD_NO_ACK' | 'HOLD_ACTIVE_RUN' | 'HOLD_RECOVERY_ELIGIBILITY' | 'FAILED' | 'DELETED_READBACK_UNPROVEN' | 'CLEARED';

/** Counts and a status only. `remaining` is null until the post-delete readback has actually measured it. */
export interface LegRecoveryReport {
    status: LegRecoveryStatus; runId: string; attempt: number; leg: string;
    scanned: number; found: number; deleted: number; remaining: number | null; otherLegs: number; nearMiss: number;
}

export interface LegRecoveryAdmin extends AdminLike {
    auth: AdminLike['auth'] & { admin: AdminLike['auth']['admin'] & {
        getUserById: (id: string) => Promise<{ data: { user?: unknown } | null; error: { status?: number; code?: string; message?: string } | null }>;
    } };
}

type Cleanup = typeof cleanupRunOwnedAccount;
type RunResidue = 'none' | 'present' | 'unknown' | 'error';

/** READ only: is any unresolved feedback fence or open save-journal claim bound to exactly this run? */
async function readRunResidue(admin: LegRecoveryAdmin, binding: RunBinding, minAgeSeconds: number, journalWasReadable: boolean | null):
    Promise<{ residue: RunResidue; journalReadable: boolean }> {
    let present = false;
    if (admin.rpc) {
        const { data, error } = await admin.rpc('list_unresolved_rwt_feedback_fences_v1', { p_min_age_seconds: minAgeSeconds });
        // Only "no such function" (a database before the fence migration, where no fence can exist) reads as none.
        if (error && error.code !== 'PGRST202') return { residue: 'error', journalReadable: false };
        if (!error) {
            if (!Array.isArray(data)) return { residue: 'error', journalReadable: false };
            present = (data as Array<{ binding?: unknown }>).some((f) => sameRunBinding({ ct_run: f?.binding }, binding));
        }
    }
    const journal = await readSaveJournalInventory(admin as never, minAgeSeconds);
    if (journal.status === 'error') return { residue: 'error', journalReadable: false };
    if (journal.status === 'incomplete') return { residue: 'unknown', journalReadable: false };
    // An inventory that was readable before and now answers "no such function" is a lost check, not zero.
    if (journal.status === 'absent') return { residue: journalWasReadable ? 'unknown' : present ? 'present' : 'none', journalReadable: false };
    if (journal.inventory.runs.some((r) => sameRunBinding({ ct_run: r.binding }, binding))) present = true;
    return { residue: present ? 'present' : 'none', journalReadable: true };
}

/**
 * Detect, then (only with the delete acknowledgement bound to `sha`) remove the one target account and prove it gone. The
 * caller runs `recoveryAuthority` and reads `claim` from the state ref first, before any credential exists.
 */
export async function recoverNightlyLeg(params: {
    admin: LegRecoveryAdmin; nowMs: number; ack: string; sha: string; domain: string | null;
    /** The slot claim as read from the nightly state ref; it must be exactly the pinned target's occurrence. */
    claim: unknown;
    target?: NightlyLegRecoveryTarget; cleanup?: Cleanup; runState?: RunAttemptStateReader; minAgeMs?: number; perPage?: number; maxPages?: number;
}): Promise<LegRecoveryReport> {
    const target = params.target ?? NIGHTLY_LEG_RECOVERY_TARGET;
    const minAgeMs = legAgeFloorMs(params.minAgeMs);
    const minAgeSeconds = Math.ceil(minAgeMs / 1000);
    const counts = { scanned: 0, found: 0, deleted: 0, remaining: null as number | null, otherLegs: 0, nearMiss: 0 };
    const report = (status: LegRecoveryStatus): LegRecoveryReport => ({ status, runId: target.runId, attempt: target.attempt, leg: target.leg, ...counts });

    if (!claimIsTarget(params.claim, target)) return report('HOLD_CLAIM_MISMATCH');
    const binding = nightlyLegBinding(target);
    if (!binding) return report('HOLD_TARGET_INVALID');

    const first = await listAuthUsersBounded(params.admin, params.perPage, params.maxPages);
    counts.scanned = first.users.length;
    if (!first.complete) return report('HOLD_INCOMPLETE_LISTING');
    const selected = selectNightlyLegTarget(first.users, { domain: params.domain, nowMs: params.nowMs, minAgeMs, target });
    counts.otherLegs = selected.otherLegs; counts.nearMiss = selected.nearMiss;
    if (selected.status !== 'ONE') return report(selected.status);
    counts.found = 1;

    // Nothing of this run that cannot be attributed to this one leg is finished here: it holds for the governed recovery.
    const before = await readRunResidue(params.admin, binding, minAgeSeconds, null);
    if (before.residue === 'error') return report('FAILED');
    if (before.residue === 'unknown') return report('HOLD_INCOMPLETE_LISTING');
    if (before.residue === 'present') return report('HOLD_RUN_RESIDUE');

    if (!SHA_RE.test(params.sha) || params.ack !== recoveryDeleteAck(params.sha)) return report('HOLD_NO_ACK');
    const runState: RunAttemptStateReader = params.runState ?? (async (b) => (await runAttemptsTerminal(b) ? 'terminal' : 'unverifiable'));
    if (await runState(binding) !== 'terminal') return report('HOLD_ACTIVE_RUN');

    const { id, email } = selected.account;
    try {
        await (params.cleanup ?? cleanupRunOwnedAccount)({ admin: params.admin as never, capturedUid: id, createdEmail: email, runOwnedPrefix: legAccountPrefix(target),
            recovery: { originalBinding: binding, dispatchSha: params.sha, deleteAck: params.ack, minAgeMs } });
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
        const again = selectNightlyLegTarget(after.users, { domain: params.domain, nowMs: params.nowMs, minAgeMs, target });
        const sameIdentity = after.users.filter((u) => (typeof u.id === 'string' && u.id.toLowerCase() === id.toLowerCase())
            || (typeof u.email === 'string' && u.email.toLowerCase() === email)).length;
        const remaining = sameIdentity + (again.status === 'NOTHING_FOUND' ? 0 : 1) + again.nearMiss;
        if (remaining !== 0) { counts.remaining = remaining; return report('FAILED'); }
        const residue = await readRunResidue(params.admin, binding, minAgeSeconds, before.journalReadable);
        if (residue.residue === 'present') { counts.remaining = 1; return report('FAILED'); }
        if (residue.residue !== 'none') return report('DELETED_READBACK_UNPROVEN');
        counts.remaining = 0;
    } catch {
        return report('DELETED_READBACK_UNPROVEN');
    }
    return report('CLEARED');
}

/** The one content-safe line a run prints. */
export function legRecoveryReportLine(r: LegRecoveryReport): string {
    return `NIGHTLY_LEG_RECOVERY status=${r.status} run=${r.runId} attempt=${r.attempt} leg=${r.leg} scanned=${r.scanned} found=${r.found} `
        + `deleted=${r.deleted} remaining=${r.remaining ?? 'unmeasured'} other_legs=${r.otherLegs} near_miss=${r.nearMiss}`;
}

const STATE_REF = 'nightly-regression-state';
const MAX_CLAIM_BYTES = 8192;

/**
 * Read-only, credential-free: the slot claim of the target's occurrence from the public nightly state ref (fixed API origin,
 * no redirects, bounded size). Null on any doubt, which the caller treats as a mismatch.
 */
export async function readNightlyClaim(fetchImpl: typeof fetch = fetch, target: NightlyLegRecoveryTarget = NIGHTLY_LEG_RECOVERY_TARGET): Promise<unknown> {
    try {
        const date = target.slot.slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
        const response = await fetchImpl(`https://api.github.com/repos/${REPOSITORY}/contents/occurrence/${date}.json?ref=${STATE_REF}`,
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
