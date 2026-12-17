// J7.c recovery adapter: turns ONE committed database receipt of recover_run_owned_interrupted_start_v1 (migration
// 20261217013000) plus an independent Auth read of the same account into the delete report the nightly recovery record
// accepts ({ mode:'delete', status:'CLEARED', found:1, deleted:1, remaining:0, runId, attempt, leg }).
//
// Two linked facts, never one: the receipt for the exact pinned target (the database removed the account in the same
// transaction that stamped it), AND the Auth admin API reporting that same account id as not found. A migration ledger row,
// a green postflight, NOTHING_FOUND (already absent), a HOLD, or an Auth lookup that is anything but an explicit not-found
// never yields CLEARED. The pin (the owner's account digest) is compared locally and sent only to the recovery RPC; it is
// never returned, logged or placed in a report.
import { createHash } from 'node:crypto';

const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN = /^[1-9][0-9]{0,19}$/;

/** legAccountDigest v1, the same string the migration recomputes in SQL. */
export function runOwnedAccountDigest({ runId, attempt, leg, userId }) {
    return createHash('sha256')
        .update(`speaksharp-nightly-leg-account/v1\n${runId}\n${attempt}\n${leg}\n${String(userId).toLowerCase()}`)
        .digest('hex');
}

function validTarget(target) {
    return target !== null && typeof target === 'object' && typeof target.key === 'string' && target.key.length > 0
        && RUN.test(target.runId ?? '') && Number.isInteger(target.attempt) && target.attempt >= 1
        && typeof target.leg === 'string' && target.leg.length > 0;
}

/**
 * Pure: the delete report, or a refusal reason. `receipt` is the jsonb answer of the recovery RPC, or of
 * read_run_owned_start_recovery_v1 after a lost response; `account` is { status: 'not_found' | 'found' | 'error' } from
 * an independent Auth admin lookup of the account id behind the pin.
 */
export function buildRunOwnedStartRecoveryReport({ target, receipt, account } = {}) {
    const no = (reason) => ({ cleared: false, reason });
    if (!validTarget(target)) return no('target-invalid');
    if (receipt === null || typeof receipt !== 'object') return no('receipt-absent');
    if (receipt.status === 'NOTHING_FOUND') return no('nothing-found');
    if (receipt.status !== 'CLEARED') return no(typeof receipt.status === 'string' && /^HOLD_|^NOT_RECOVERED$/.test(receipt.status)
        ? receipt.status.toLowerCase().replaceAll('_', '-') : 'receipt-status-unknown');
    if (receipt.target !== target.key || receipt.runId !== target.runId || receipt.attempt !== target.attempt
        || receipt.leg !== target.leg) return no('receipt-target-mismatch');
    if (receipt.pinned !== true || receipt.found !== 1 || receipt.deleted !== 1 || receipt.remaining !== 0)
        return no('receipt-counts-invalid');
    if (typeof receipt.completedAt !== 'string' || Number.isNaN(Date.parse(receipt.completedAt))) return no('receipt-uncommitted');
    if (account?.status !== 'not_found') return no(account?.status === 'found' ? 'account-still-present' : 'account-unverified');
    return { cleared: true, report: { mode: 'delete', status: 'CLEARED', found: 1, deleted: 1, remaining: 0,
        runId: target.runId, attempt: target.attempt, leg: target.leg } };
}

/**
 * Effectful wrapper. `rpc(name, args)` calls a service-role database function and resolves its jsonb answer;
 * `getUserById(id)` resolves { status } from the Auth admin API. The account id and pin come from the protected input; the
 * pin must be this account's digest for this exact target before anything is called. A lost recovery response is resumed
 * by reading the committed receipt, never by calling the recovery again.
 */
export async function collectRunOwnedStartRecovery({ target, userId, pin, rpc, getUserById } = {}) {
    const no = (reason) => ({ cleared: false, reason });
    if (!validTarget(target) || typeof rpc !== 'function' || typeof getUserById !== 'function') return no('collector-unbound');
    if (!UUID.test(String(userId ?? '').toLowerCase()) || !DIGEST.test(pin ?? '')) return no('identity-input-invalid');
    if (runOwnedAccountDigest({ ...target, userId }) !== pin) return no('identity-input-mismatch');
    let receipt;
    try {
        receipt = await rpc('recover_run_owned_interrupted_start_v1', { p_target: target.key, p_owner_digest: pin });
    } catch {
        try {
            receipt = await rpc('read_run_owned_start_recovery_v1', { p_target: target.key });
        } catch {
            return no('receipt-unreadable');
        }
    }
    let account;
    try {
        account = await getUserById(String(userId).toLowerCase());
    } catch {
        account = { status: 'error' };
    }
    return buildRunOwnedStartRecoveryReport({ target, receipt, account });
}
