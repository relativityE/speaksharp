/**
 * READ-ONLY, run-wide inventory of ONE pinned nightly occurrence (PO 12-15, after nightly run 49002004878 ended with no
 * cleanup record). It does not ask what each leg did that night; it asks whether anything of that run remains on Production
 * NOW. Nothing here writes, deletes or repairs: an account found is counted, never touched.
 *
 * Three terminal outcomes and no other (review, 12-15):
 *   CLEARED     every source was read completely and every count is zero
 *   RESIDUE     every source was read completely and at least one count is not zero
 *   UNREADABLE  at least one source could not be read completely, or a surface that could hold this run's rows has no read
 *               path. Unknown is never zero.
 *
 * The target is the reviewed constant NIGHTLY_RUN_INVENTORY_TARGET (no dispatch selector). The run's mark is its public run id:
 * every disposable address is minted `<prefix><label>-<13-digit ms>-<run id>@<domain>` BEFORE signup (rwtJourney
 * newDisposableEmail), so an account killed before its server-written `ct_run` binding still carries it. An account counts
 * when EITHER its address local part ends in `-<run id>` (any label, any domain) OR its `ct_run.runId` is the run.
 *
 * Sources that decide (each `read` with a count, or `unreadable` with a literal reason chosen here):
 *   accounts  the complete Auth listing; an incomplete listing is unreadable
 *   fences    unresolved feedback fences bound to the run (list_unresolved_rwt_feedback_fences_v1, no age filter)
 *   journal   open save-journal claims bound to the run. A claim with no binding could be this run's: unreadable. A claim on a
 *             LIVE account is this run's only if that account is one of the run's accounts, which `accounts` already counts.
 *   trial     trial_entitlements rows carrying the run-marked address (run-owned cleanup pre-deletes them and reads zero)
 *   spend     provider_spend_attempts stored under `<run id>-<attempt>` that are still `reserved` or `unsettled`: an open
 *             obligation. Settled attempts and the run's grant binding are closed ledger history: they are counted and
 *             reported under `history`, never as residue, and if either cannot be read the source is unreadable.
 *             coaching_fallback_attempts carries no run or account, so an open row there cannot be tied to any run: while one
 *             exists the source is unreadable.
 *   feedback  user_issue_reports that carry a synthetic journey text and have NO owner. The product keeps feedback after an
 *             account is deleted, so a real user's ownerless report is retained on purpose and is never counted. A run's own
 *             reports are named by its feedback fence (the `fences` source). An ownerless synthetic report outside that can
 *             no longer be tied to any run: it is unreadable, never zero.
 * `intentional` surfaces (review, 12-15, in writing) are retained on purpose and are not residue; each records why.
 * Surfaces with no read path for this caller are named in RUN_INVENTORY_SURFACES. `not-reachable` needs the reviewed writer
 * chain recorded there; anything else is `unreadable` and holds the whole result UNREADABLE.
 *
 * The report is content-safe: the public run id and attempt, counts, journey labels (code literals) and literal reasons. Never
 * an account id, an address or a row.
 */
import fs from 'node:fs';
import { NIGHTLY_RUN_INVENTORY_TARGET, claimIsInventoryTarget } from '../../../tools/cloud-test/nightly/nightly-run-inventory-record.cjs';
import { readSaveJournalInventory } from './runOwnedCleanup';
import { listAuthUsersBounded, type AdminLike, type AuthUserLike } from './rwtInterruptedRunRecovery';
import { inventoryTokenVerdict, verifyClaimReceipt, type ClaimVerdict } from '../../../tools/cloud-test/nightly/nightly-run-inventory-claim.cjs';
import { PRESERVED_SNAPSHOT_BOUND, PRESERVED_UNATTRIBUTED_PIN, judgePreservedSnapshot, preservedPinMatchesTarget, preservedPinState } from '../../../tools/cloud-test/nightly/preserved-unattributed-feedback.cjs';

export type RunInventoryTarget = typeof NIGHTLY_RUN_INVENTORY_TARGET;

/** Why a source was unreadable: WHICH read failed, never what it returned. Every value is a literal chosen here. */
export const RUN_INVENTORY_REASONS = Object.freeze(['listing_error', 'listing_incomplete', 'fences_error', 'fences_absent', 'fence_shape',
    'fence_binding', 'journal_absent', 'journal_incomplete', 'journal_error', 'journal_binding', 'journal_unbound', 'trial_error',
    'spend_error', 'spend_unattributed_open', 'feedback_error', 'feedback_unattributed', 'feedback_malformed', 'feedback_read_drift',
    'feedback_set_drift'] as const);
export type RunInventoryReason = typeof RUN_INVENTORY_REASONS[number];

export const RUN_INVENTORY_SOURCES = Object.freeze(['accounts', 'fences', 'journal', 'trial', 'spend', 'feedback'] as const);
export type RunInventorySource = typeof RUN_INVENTORY_SOURCES[number];

/**
 * Surfaces that survive an account's deletion and that this caller cannot SELECT (service_role holds no privilege and no
 * read function exists). `not-reachable`: the reviewed chain shows no Dec 12 Production leg could write it. `unreadable`: a
 * leg could have written it and nothing can count it, so the inventory cannot clear.
 */
export type RunInventorySurfaceClass = 'cascade' | 'source' | 'covered' | 'global' | 'intentional' | 'not-reachable' | 'out-of-scope' | 'unreadable';
export type RunInventorySurface = { table: string; class: RunInventorySurfaceClass; why: string };
const CLOSURE_CHAIN = 'written only by service-role functions called from the account-closure, stripe-checkout and stripe-webhook Edge functions; no authenticated writer and no trigger; the served frontend reaches them only from an Upgrade/Pricing click or /account/delete, which no Production leg of the pinned source performs (its deletion and billing legs run on the disposable local stack)';
const many = (tables: readonly string[], cls: RunInventorySurfaceClass, why: string): RunInventorySurface[] => tables.map((table) => ({ table, class: cls, why }));
/**
 * The coverage manifest (review, 12-15): EVERY public table, plus file storage and telemetry, with its class and the evidence for it. Nothing is
 * left out of coverage by omission: RUN_INVENTORY_REQUIRED names what must be here, a unit test pins that list to the tables
 * the migrations create, and a manifest that misses one, repeats one or leaves one unverified holds the result UNREADABLE.
 *   cascade        deleted with the account (foreign key ON DELETE CASCADE): the `accounts` source accounts for it
 *   source         read by a counted source (named in `why`)
 *   covered        accounted for by a counted source through the evidence in `why`
 *   global         configuration or a singleton: holds no account or run row
 *   intentional    retained on purpose; not residue (review, in writing)
 *   not-reachable  the historical writer chain shows no Production leg of the pinned source could write it. Source evidence
 *                  only: it is NOT a zero count and is never reported as one.
 *   out-of-scope   a separate retention scope this inventory neither reads nor clears
 *   unreadable     a leg could have written it and nothing can count it: holds the whole result UNREADABLE
 */
export const RUN_INVENTORY_SURFACES: readonly RunInventorySurface[] = Object.freeze([
    ...many([
        'account_closure_tokens', 'account_coaching_operations', 'account_portal_operations', 'active_app_instance', 'active_recording_lease',
        'ai_suggestion_authority_receipts', 'ai_suggestion_usage_daily', 'coaching_review_evidence',
        'formatter_usage_daily', 'objective_account_capability', 'objective_action', 'objective_action_dispute',
        'objective_brief', 'objective_brief_point', 'objective_evidence', 'objective_project', 'objective_session',
        'objective_source_recording', 'practice_privacy_choices', 'progress_recommendation_attempts',
        'progress_recommendations', 'recording_start_abandonments', 'session_attribution_authority',
        'session_attribution_challenge', 'session_attribution_unattributed', 'session_progress_content_evidence',
        'session_progress_evaluations', 'sessions', 'transcript_retention_arming',
        'transcript_retention_legacy_classifications', 'transcript_retention_replacement_context',
        'transcript_retention_tombstones', 'trial_expiry_save_admissions', 'usage_checkpoints', 'user_filler_words', 'user_goals', 'user_profiles'
    ], 'cascade', 'foreign key to the account (or to a row that has one) with ON DELETE CASCADE: gone when the account is, which the accounts source counts'),
    { table: 'rwt_feedback_fences', class: 'source', why: 'fences: unresolved fences bound to the run' },
    { table: 'account_save_journal_cleanup_claims', class: 'source', why: 'journal: open claims by run binding; an unbound claim is unreadable' },
    { table: 'trial_entitlements', class: 'source', why: 'trial: rows whose address carries the run mark' },
    { table: 'provider_spend_attempts', class: 'source', why: 'spend: attempts under the stored run-and-attempt key' },
    { table: 'provider_spend_grant_runs', class: 'source', why: 'spend: the grant binding under the stored run-and-attempt key, reported as history' },
    { table: 'coaching_fallback_attempts', class: 'source', why: 'spend: names no run, so any open row makes spend unreadable' },
    { table: 'user_issue_reports', class: 'source', why: 'feedback: ownerless reports with a synthetic journey text are unreadable; run-owned ones are named by the fences source' },
    { table: 'account_save_obligations', class: 'covered', why: 'journal: the only account-delete path of the pinned source (run-owned cleanup) claims the save journal with its run binding before it deletes the account, so a surviving row keeps a run-bound claim that the journal source counts' },
    ...many([
        'account_billing_coordination', 'account_closure_attestation_state', 'account_closure_drain_attestations',
        'account_completion_activations', 'account_completion_configuration', 'app_instance_rollout', 'coaching_fallback_months',
        'coaching_fallback_override', 'coaching_fallback_state', 'coaching_model_pin', 'coaching_model_selection',
        'provider_spend_grants', 'tier_configs', 'transcript_retention_activation',
        'transcript_retention_function_pins'
    ], 'global', 'configuration, a singleton or an operator record: it has no account, address or run column, so no leg leaves a row of its own there'),
    // Review, 12-15 (written): retained local tombstones. No foreign key to the account, sha256 digests and fixed enums only (no
    // transcript, suggestion, address or id), every privilege revoked from every role, and nothing settles or acts on a row.
    { table: 'account_coaching_local_fences', class: 'intentional', why: 'terminal digest-only record of an unknown coaching outcome; read only by finish_account_coaching_local_v1 to answer a replay' },
    { table: 'account_coaching_fences', class: 'intentional', why: 'digest-only coaching fence; no caller writes it' },
    { table: 'account_coaching_expiry_fences', class: 'intentional', why: 'digest-only coaching expiry fence; no caller writes it' },
    // Review, 12-16 (written): the protected durable receipt ledger of interrupted-Start recovery (20261217013000). Retained on
    // purpose as the write-once proof of what recovery deleted. Every table privilege is revoked from every role; it is reached only
    // through service-role functions that require the target key (and the registered pin to return the recovered id). This
    // inventory never reads it and reports no count for it: not a zero, not residue.
    { table: 'run_owned_start_recovery_targets', class: 'intentional', why: 'protected durable receipt ledger of interrupted-Start recovery: write-once pin and completion receipt per target, no table privilege for any role, read only through service-role functions keyed by target (and pin for the recovered id); never counted, never reported as zero' },
    // account_closure_attempts is here on its writer chain alone: no role can read it, and no counted source does.
    ...many([
        'account_billing_fences', 'account_checkout_operations', 'account_checkout_rejections',
        'account_checkout_snapshot_permits', 'account_closure_attempts', 'account_closure_billing_permits',
        'account_completion_coverage', 'account_completion_executions', 'account_completion_stages',
        'account_completion_qualification_grants', 'account_completion_status_capabilities',
        'account_completion_superseded_executions', 'account_completion_superseded_stages',
        'account_completion_retired_coverage'
    ], 'not-reachable', CLOSURE_CHAIN),
    ...many([
        'processed_webhook_events', 'stripe_refund_followups', 'stripe_subscription_tombstones'
    ], 'not-reachable', 'written only by the stripe-webhook Edge function on a Stripe event; no Production leg of the pinned source makes a Stripe call (its billing legs run on the disposable local stack with test keys)'),
    { table: 'transcript_retention_expiry_grants', class: 'not-reachable', why: 'its only writer, expire_transcripts_newest_one, inserts and deletes the row in the same transaction; no role holds INSERT and no trigger writes it' },
    { table: 'guided_waitlist', class: 'not-reachable', why: 'written only by the guided-waitlist Edge function behind the public waitlist form, which no Production leg of the pinned source submits' },
    { table: 'storage.objects', class: 'not-reachable', why: 'no frontend, Edge function or live journey of the pinned source uploads an object, and no migration creates a bucket or a storage policy; the only uploader is the ops-health publisher script, which writes one fixed summary object from its own workflow; closure code only removes objects' },
    { table: 'posthog', class: 'out-of-scope', why: 'telemetry has its own retention scope: this inventory neither queries nor deletes it and makes no claim that telemetry was cleared' },
]);

/** Every surface the manifest must classify: each public table the migrations create, plus file storage and telemetry. Pinned by a unit test. */
export const RUN_INVENTORY_REQUIRED: readonly string[] = Object.freeze(RUN_INVENTORY_SURFACES.map((s) => s.table));
const SURFACE_CLASSES: readonly string[] = ['cascade', 'source', 'covered', 'global', 'intentional', 'not-reachable', 'out-of-scope'];

/**
 * Pure: the required surfaces a manifest does not verifiably classify — missing, listed twice, marked unreadable, of an
 * unknown class or without evidence — plus anything it marks unreadable. Any entry holds the result UNREADABLE.
 */
export function runInventoryCoverageGaps(manifest: unknown, required: readonly string[] = RUN_INVENTORY_REQUIRED): string[] {
    if (!Array.isArray(manifest)) return [...required];
    const ok = new Map<string, number>();
    const gaps = new Set<string>();
    for (const s of manifest as Array<Partial<RunInventorySurface> | null>) {
        const table = typeof s?.table === 'string' && s.table !== '' ? s.table : null;
        if (table === null) { gaps.add('invalid'); continue; }
        ok.set(table, (ok.get(table) ?? 0) + 1);
        if (!SURFACE_CLASSES.includes(String(s?.class)) || typeof s?.why !== 'string' || s.why.trim().length < 20) gaps.add(table);
    }
    for (const table of required) if (ok.get(table) !== 1) gaps.add(table);
    for (const [table, n] of ok) if (n !== 1) gaps.add(table);
    return [...gaps].sort();
}

/**
 * `preserved`: the feedback source only, and only for the one pinned run (preserved-unattributed-feedback.cjs): the exact
 * pinned set of ownerless synthetic reports, read in one bounded snapshot and left intact. It is never a count of zero.
 */
export type SourceRead = { state: 'read'; count: number } | { state: 'unreadable'; reason: RunInventoryReason }
    | { state: 'preserved'; unresolved: number; digest: string };
/** PRESERVED_UNATTRIBUTED: every other source read 0 and feedback is exactly the pinned preserved set. It never clears. */
export type RunInventoryStatus = 'CLEARED' | 'RESIDUE' | 'UNREADABLE' | 'HOLD_CLAIM_MISMATCH' | 'PRESERVED_UNATTRIBUTED';

export interface RunInventoryReport {
    status: RunInventoryStatus; runId: string; attempt: number; scanned: number;
    sources: Record<RunInventorySource, SourceRead>;
    /** Accounts of the run by journey label (a code literal), `other` when the address names none. Empty unless accounts were read. */
    accountsByLabel: Record<string, number>;
    /** Table names of surfaces with no read path that hold the result UNREADABLE. */
    unreadableSurfaces: string[];
    /** Closed spend-ledger history of the run (settled attempts, grant bindings): reported, never residue. Null = not read. */
    history: { spendSettled: number | null; spendBindings: number | null };
}

const isRow = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unreadable = (reason: RunInventoryReason): SourceRead => ({ state: 'unreadable', reason });
const read = (count: number): SourceRead => ({ state: 'read', count });
const BINDING_KEYS = ['repository', 'workflow', 'runId', 'runAttempt', 'role'] as const;
const isCompleteBinding = (v: unknown): v is Record<typeof BINDING_KEYS[number], string> => isRow(v)
    && Object.keys(v).length === BINDING_KEYS.length && BINDING_KEYS.every((key) => typeof v[key] === 'string' && v[key] !== '');

/** Pure: the run's accounts in a COMPLETE listing, by label. An account counts by address mark OR by server-written binding. */
export function countRunAccounts(users: readonly AuthUserLike[], runId: string): { count: number; byLabel: Record<string, number> } {
    const marked = new RegExp(`-${escapeRe(runId)}$`);
    const labelled = new RegExp(`^rwt-journey-([a-z0-9]+(?:-[a-z0-9]+)*)-\\d{13}-${escapeRe(runId)}$`);
    const byLabel: Record<string, number> = {};
    let count = 0;
    for (const user of users) {
        const local = typeof user.email === 'string' ? (user.email.toLowerCase().split('@')[0] ?? '') : '';
        const ctRun = isRow(user.app_metadata) ? user.app_metadata.ct_run : undefined;
        const bound = isRow(ctRun) && String(ctRun.runId ?? '') === runId;
        if (!marked.test(local) && !bound) continue;
        count += 1;
        const label = labelled.exec(local)?.[1] ?? 'other';
        byLabel[label] = (byLabel[label] ?? 0) + 1;
    }
    return { count, byLabel };
}

type CountAnswer = { count: number | null; error: unknown };
export type CountQuery = PromiseLike<CountAnswer> & {
    eq: (column: string, value: string) => CountQuery; in: (column: string, values: readonly string[]) => CountQuery;
    like: (column: string, pattern: string) => CountQuery; is: (column: string, value: null) => CountQuery; or: (filters: string) => CountQuery;
};
type SnapshotAnswer = { data: unknown; count: number | null; error: unknown };
export type SnapshotQuery = PromiseLike<SnapshotAnswer> & {
    is: (column: string, value: null) => SnapshotQuery; or: (filters: string) => SnapshotQuery;
    order: (column: string, options: { ascending: boolean }) => SnapshotQuery; range: (from: number, to: number) => SnapshotQuery;
};
export interface RunInventoryAdmin extends AdminLike {
    from: (table: string) => {
        select: ((columns: string, options: { count: 'exact'; head: true }) => CountQuery)
            & ((columns: string, options: { count: 'exact' }) => SnapshotQuery);
    };
}

const FENCES_FN = 'list_unresolved_rwt_feedback_fences_v1';

async function readFences(admin: RunInventoryAdmin, runId: string): Promise<SourceRead> {
    if (typeof admin.rpc !== 'function') return unreadable('fences_error');
    let answer: { data: unknown; error: unknown };
    try {
        answer = await admin.rpc(FENCES_FN, { p_min_age_seconds: 0 }) as typeof answer;
    } catch {
        return unreadable('fences_error');
    }
    if (!isRow(answer)) return unreadable('fence_shape');
    if (answer.error) return unreadable(isRow(answer.error) && answer.error.code === 'PGRST202' ? 'fences_absent' : 'fences_error');
    if (!Array.isArray(answer.data) || !answer.data.every(isRow)) return unreadable('fence_shape');
    // `{}` or a partial binding could never equal this run and would read as zero: it is unreadable instead.
    const bindings = (answer.data as Array<Record<string, unknown>>).map((row) => row.binding);
    if (!bindings.every(isCompleteBinding)) return unreadable('fence_binding');
    return read(bindings.filter((b) => (b as { runId: string }).runId === runId).length);
}

async function readJournal(admin: RunInventoryAdmin, runId: string): Promise<SourceRead> {
    const journal = await readSaveJournalInventory(admin as never, 0);
    if (journal.status !== 'ok') return unreadable(journal.status === 'absent' ? 'journal_absent' : journal.status === 'incomplete' ? 'journal_incomplete' : 'journal_error');
    if (!journal.inventory.runs.every((run) => isCompleteBinding(run.binding))) return unreadable('journal_binding');
    // A claim made for an account deleted before its binding was written names no run: it could be this run's.
    if (journal.inventory.unbound !== 0) return unreadable('journal_unbound');
    return read(journal.inventory.runs.filter((run) => (run.binding as { runId: string }).runId === runId)
        .reduce((n, run) => n + run.claims, 0));
}

const exactCount = (answer: CountAnswer | null | undefined): number | null =>
    (isRow(answer) && !answer.error && Number.isSafeInteger(answer.count) && (answer.count as number) >= 0 ? answer.count as number : null);

async function readTrial(admin: RunInventoryAdmin, runId: string): Promise<SourceRead> {
    try {
        // The run id is digits only (the target's RUN shape), so the pattern holds no LIKE wildcard of its own.
        const n = exactCount(await admin.from('trial_entitlements').select('email', { count: 'exact', head: true }).like('email', `%-${runId}@%`));
        return n === null ? unreadable('trial_error') : read(n);
    } catch {
        return unreadable('trial_error');
    }
}

/** Every description a live journey types into the feedback form starts with one of these (tests/live, pinned source). */
export const SYNTHETIC_FEEDBACK_PREFIXES = Object.freeze(['Automated RWT feedback', 'RWT automated journey check', 'Synthetic J8 review:'] as const);

async function readFeedback(admin: RunInventoryAdmin, target: RunInventoryTarget, pin: unknown): Promise<SourceRead> {
    const marked = SYNTHETIC_FEEDBACK_PREFIXES.map((prefix) => `description.like.${prefix.replace(/[,()]/g, '')}*`).join(',');
    const pinState = preservedPinState(pin);
    if (pinState === 'malformed') return unreadable('feedback_malformed');
    if (pinState === 'active' && preservedPinMatchesTarget(pin, target)) {
        // ONE bounded snapshot: the rows and the exact count in the same response, judged against the pinned count and digest.
        try {
            const answer = await admin.from('user_issue_reports').select('id', { count: 'exact' }).is('user_id', null).or(marked)
                .order('id', { ascending: true }).range(0, PRESERVED_SNAPSHOT_BOUND - 1);
            const judged = judgePreservedSnapshot(answer, pin);
            return judged.ok ? { state: 'preserved', unresolved: judged.unresolved, digest: judged.digest } : unreadable(judged.reason);
        } catch {
            return unreadable('feedback_error');
        }
    }
    try {
        const n = exactCount(await admin.from('user_issue_reports').select('id', { count: 'exact', head: true }).is('user_id', null).or(marked));
        if (n === null) return unreadable('feedback_error');
        return n === 0 ? read(0) : unreadable('feedback_unattributed');
    } catch {
        return unreadable('feedback_error');
    }
}

/** The spend ledger stores the run as `<run id>-<attempt>` (provider_spend_attempts.run_id CHECK), never the bare run id. */
export const spendRunKey = (runId: string, attempt: number): string => `${runId}-${attempt}`;

async function readSpend(admin: RunInventoryAdmin, key: string): Promise<{ source: SourceRead; settled: number | null; bindings: number | null }> {
    const failed = { source: unreadable('spend_error'), settled: null, bindings: null };
    try {
        const attempts = () => admin.from('provider_spend_attempts').select('run_id', { count: 'exact', head: true }).eq('run_id', key);
        const open = exactCount(await attempts().in('state', ['reserved', 'unsettled']));
        const settled = exactCount(await attempts().eq('state', 'settled'));
        const all = exactCount(await attempts());
        const bindings = exactCount(await admin.from('provider_spend_grant_runs').select('run_id', { count: 'exact', head: true }).eq('run_id', key));
        // Every attempt must be in a state this reader knows: a row in any other state is not zero open obligations.
        if (open === null || settled === null || all === null || bindings === null || open + settled !== all) return failed;
        // The fallback ledger names no run: an open row there could be anyone's, so it is unknown, never zero.
        const unattributed = exactCount(await admin.from('coaching_fallback_attempts').select('state', { count: 'exact', head: true }).in('state', ['reserved', 'unsettled']));
        if (unattributed === null) return failed;
        if (unattributed !== 0) return { source: unreadable('spend_unattributed_open'), settled, bindings };
        return { source: read(open), settled, bindings };
    } catch {
        return failed;
    }
}

/** Pure: the one terminal outcome for a set of source reads and the surfaces that cannot be read at all. */
export function runInventoryStatus(sources: Record<RunInventorySource, SourceRead>, unreadableSurfaces: readonly string[]):
    'CLEARED' | 'RESIDUE' | 'UNREADABLE' | 'PRESERVED_UNATTRIBUTED' {
    const feedback = sources?.feedback;
    if (feedback?.state === 'preserved') {
        const others = RUN_INVENTORY_SOURCES.filter((key) => key !== 'feedback').map((key) => sources[key]);
        const preservedOk = Number.isSafeInteger(feedback.unresolved) && feedback.unresolved > 0 && /^[a-f0-9]{64}$/.test(feedback.digest ?? '');
        if (unreadableSurfaces.length > 0 || !preservedOk || others.some((s) => s?.state !== 'read' || !Number.isSafeInteger(s.count) || s.count < 0)) return 'UNREADABLE';
        return others.every((s) => s.state === 'read' && s.count === 0) ? 'PRESERVED_UNATTRIBUTED' : 'RESIDUE';
    }
    const reads = RUN_INVENTORY_SOURCES.map((key) => sources[key]);
    if (unreadableSurfaces.length > 0 || reads.some((s) => s?.state !== 'read' || !Number.isSafeInteger(s.count) || s.count < 0)) return 'UNREADABLE';
    return reads.every((s) => s.state === 'read' && s.count === 0) ? 'CLEARED' : 'RESIDUE';
}

/**
 * Read every source once. `claim` is the slot claim as read from the nightly state ref and must be exactly the pinned
 * occurrence; otherwise nothing is read. Every source is attempted even when an earlier one is unreadable, so one report names
 * every read that failed.
 */
export async function inventoryNightlyRun(params: {
    admin: RunInventoryAdmin; claim: unknown; target?: RunInventoryTarget; perPage?: number; maxPages?: number; preservedPin?: unknown;
    /** The coverage manifest to verify; the reviewed one unless a test supplies another. */
    surfaces?: unknown;
}): Promise<RunInventoryReport> {
    const target = params.target ?? NIGHTLY_RUN_INVENTORY_TARGET;
    const none = unreadable('listing_error');
    const base = { runId: target.runId, attempt: target.attempt, scanned: 0, accountsByLabel: {} as Record<string, number>,
        history: { spendSettled: null as number | null, spendBindings: null as number | null } };
    if (!claimIsInventoryTarget(params.claim, target)) {
        return { ...base, status: 'HOLD_CLAIM_MISMATCH', sources: { accounts: none, fences: none, journal: none, trial: none, spend: none, feedback: none }, unreadableSurfaces: [] };
    }
    let accounts: SourceRead;
    let scanned = 0;
    let byLabel: Record<string, number> = {};
    try {
        const listing = await listAuthUsersBounded(params.admin, params.perPage, params.maxPages);
        scanned = listing.users.length;
        if (!listing.complete) accounts = unreadable('listing_incomplete');
        else {
            const counted = countRunAccounts(listing.users, target.runId);
            accounts = read(counted.count);
            byLabel = counted.byLabel;
        }
    } catch {
        accounts = unreadable('listing_error');
    }
    const fences = await readFences(params.admin, target.runId);
    const journal = await readJournal(params.admin, target.runId);
    const trial = await readTrial(params.admin, target.runId);
    const spend = await readSpend(params.admin, spendRunKey(target.runId, target.attempt));
    const feedback = await readFeedback(params.admin, target, 'preservedPin' in params ? params.preservedPin : PRESERVED_UNATTRIBUTED_PIN);
    const sources: Record<RunInventorySource, SourceRead> = { accounts, fences, journal, trial, spend: spend.source, feedback };
    const unreadableSurfaces = runInventoryCoverageGaps('surfaces' in params ? params.surfaces : RUN_INVENTORY_SURFACES);
    return { ...base, scanned, accountsByLabel: byLabel, status: runInventoryStatus(sources, unreadableSurfaces), sources, unreadableSurfaces,
        history: { spendSettled: spend.settled, spendBindings: spend.bindings } };
}

/** The inventory process holds no GitHub token (names only). Checked before the claim and before any credential is used. */
export const runInventoryTokenVerdict = (env: Record<string, string | undefined>): { ok: true } | { ok: false; reason: string } =>
    inventoryTokenVerdict({ ...env });

/**
 * The slot claim this run's own preflight step verified (rc-gates.yml reads it with the workflow's read-only token, so no
 * GitHub token reaches the step that holds the Production credential). The receipt must be exactly this run's — same run,
 * first attempt, same commit — and its claim exactly the pinned occurrence. Never throws: anything else is a fixed reason.
 */
export function readRunInventoryClaim(file: string, run: { runId: string; attempt: string; sha: string }, target?: RunInventoryTarget): ClaimVerdict {
    let text = '';
    try {
        if (file !== '') text = fs.readFileSync(file, 'utf8');
    } catch {
        text = '';
    }
    return verifyClaimReceipt(text, run, target);
}

/** An inventory with no credentials read nothing, so it FAILS: a skip could be mistaken for a run that found nothing. */
export function runInventoryCredentialVerdict(p: { hasUrl: boolean; hasServiceRole: boolean }): { ok: boolean; message: string } {
    return p.hasUrl === true && p.hasServiceRole === true
        ? { ok: true, message: 'credentials configured' }
        : { ok: false, message: 'NOT INVENTORIED: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured; nothing was read' };
}

/** The run passes only when nothing of the pinned run remains. Residue and unreadable are honest outcomes, and both fail it. */
export function runInventoryVerdict(report: RunInventoryReport): { ok: boolean; message: string } {
    if (report?.status === 'CLEARED' && runInventoryStatus(report.sources, report.unreadableSurfaces ?? ['invalid']) === 'CLEARED') {
        return { ok: true, message: 'CLEARED: every source was read completely and nothing of the pinned run remains' };
    }
    const status = report?.status === 'RESIDUE' || report?.status === 'UNREADABLE' || report?.status === 'HOLD_CLAIM_MISMATCH'
        || report?.status === 'PRESERVED_UNATTRIBUTED' ? report.status : 'UNREADABLE';
    return { ok: false, message: `NOT CLEARED (${status}): see the NIGHTLY_RUN_INVENTORY line for counts and reasons; nothing was changed` };
}

export const RUN_INVENTORY_RECEIPT_SCHEMA = 'speaksharp-nightly-run-inventory-receipt/v1';
export const RUN_INVENTORY_SPEC = 'tests/live/nightly-run-inventory.live.spec.ts';

/**
 * The one content-safe line a run prints: a receipt binding the report to the exact workflow run, attempt and commit that
 * produced it, so the separate writer can refuse a result that is not this run's. Public run ids, counts, journey labels and
 * literal reasons only.
 */
export const runInventoryReportLine = (report: RunInventoryReport, producedBy: { runId: string; attempt: string; sha: string }): string =>
    `NIGHTLY_RUN_INVENTORY ${JSON.stringify({ schema: RUN_INVENTORY_RECEIPT_SCHEMA, spec: RUN_INVENTORY_SPEC,
        inventory: { runId: String(producedBy?.runId ?? ''), attempt: String(producedBy?.attempt ?? ''), sha: String(producedBy?.sha ?? '') }, report })}`;
