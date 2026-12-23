// J7.c recovery adapter: turns ONE committed database receipt of recover_run_owned_interrupted_start_v1 (migration
// 20261217013000) plus an independent Auth read of the same account into the delete report the nightly recovery record
// accepts ({ mode:'delete', status:'CLEARED', found:1, deleted:1, remaining:0, runId, attempt, leg }).
//
// Two linked facts, never one: the receipt for the exact pinned target (the database removed the account in the same
// transaction that stamped it), AND the Auth admin API reporting that same account id as not found. A migration ledger row,
// a green postflight, NOTHING_FOUND (already absent), a HOLD, or an Auth lookup that is anything but an explicit not-found
// never yields CLEARED. The pin (the owner's account digest) is sent only to the recovery and the account-id read; it and the
// account id are never returned, logged or placed in a report. Before the one recovery call, the pin is registered for the exact
// target and must be confirmed (register_run_owned_start_recovery_pin_v1 answers pinned: true for this same digest).
import { createHash } from 'node:crypto';

const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUN = /^[1-9][0-9]{0,19}$/;

/** legAccountDigest v1, the same string the migration recomputes in SQL. */
/** The only target the one-time pin repair (20261217140000) accepts. */
const J1E_COMPLETED_TAKE_KEY = '2026-12-19-run-50509789181/J1.e';
export const J7C_REPIN_TARGET = '2026-12-16-run-49809044924/J7.c';

export function runOwnedAccountDigest({ runId, attempt, leg, userId }) {
    return createHash('sha256')
        .update(`speaksharp-nightly-leg-account/v1\n${runId}\n${attempt}\n${leg}\n${String(userId).toLowerCase()}`)
        .digest('hex');
}

/**
 * The Auth admin `getUserById` answer ({ data, error }) for the one account id, as { status }. Strict (Sam, #2225 review 3):
 * only GoTrue's explicit user-not-found answer proves the id is gone, i.e. HTTP 404 with code `user_not_found`, or the exact
 * legacy user-specific 404 `User not found` with no code. A generic 404 (a proxy or a wrong route), any other code or text,
 * or a user returned together with an error is `error`, which never clears. The same user back, with no error, is `found`.
 */
export function authLookupStatus(answer, id) {
    if (answer === null || typeof answer !== 'object') return { status: 'error' };
    const { data, error } = answer;
    if (error) {
        if (data?.user) return { status: 'error' };
        const explicit = error.status === 404 && (error.code === 'user_not_found'
            || ((error.code === undefined || error.code === null) && error.message === 'User not found'));
        return explicit ? { status: 'not_found' } : { status: 'error' };
    }
    const user = data?.user;
    return user && typeof user.id === 'string' && typeof id === 'string' && user.id.toLowerCase() === id.toLowerCase()
        ? { status: 'found' } : { status: 'error' };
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
 * `getUserById(id)` resolves { status } from the Auth admin API. The only protected input is the pin (the owner's account
 * digest); the account id is never an input. A committed receipt is read first and is never re-run: a fresh process after a
 * lost response or a killed process only reads. The account id behind a committed receipt comes from
 * read_run_owned_start_recovery_account_v1, which returns it only against the registered pin; this process then recomputes
 * the digest from that id and requires it to equal the pin, and asks Auth for that id. The id is used in memory only and
 * never appears in a result.
 */
export async function collectRunOwnedStartRecovery({ target, pin, repinFrom, rpc, getUserById } = {}) {
    const no = (reason) => ({ cleared: false, reason });
    if (!validTarget(target) || typeof rpc !== 'function' || typeof getUserById !== 'function') return no('collector-unbound');
    // The one J7.c pin repair (20261217140000): only for that exact target, only from a well-formed wrong pin, and never with a
    // supplied pin: the database derives the corrected pin itself and returns it on success, and it is held in memory only.
    if (repinFrom !== undefined) {
        if (target.key !== J7C_REPIN_TARGET || !DIGEST.test(repinFrom ?? '') || pin !== undefined) return no('repin-unbound');
    } else if (!DIGEST.test(pin ?? '')) return no('identity-input-invalid');
    const read = () => rpc('read_run_owned_start_recovery_v1', { p_target: target.key });
    let receipt;
    try {
        receipt = await read();
    } catch {
        return no('receipt-unreadable');
    }
    if (receipt?.status === 'NOT_RECOVERED') {
        // The exact target is checked on the readback BEFORE the first write (pin or recovery), not only on the final receipt.
        if (receipt.target !== target.key) return no('receipt-target-mismatch');
        // The J7.c repair first, when asked: the database replaces the wrong pin only after the selected account and the
        // original run's own claim in the J7.c job window agree, and answers with the pin it derived. Anything but
        // `repinned: true` with a well-formed pin other than `from` holds with no register or recovery call.
        if (repinFrom !== undefined) {
            let repinned;
            try {
                repinned = await rpc('repin_run_owned_start_recovery_j7c_v1', { p_from: repinFrom });
            } catch {
                return no('repin-unconfirmed');
            }
            if (repinned?.repinned !== true || typeof repinned.pin !== 'string' || !DIGEST.test(repinned.pin) || repinned.pin === repinFrom)
                return no('repin-unconfirmed');
            pin = repinned.pin;
        }
        // J1.e: the corrected recovery and both its migrations must be installed BEFORE the pin. After a partial apply the check
        // does not exist (an rpc error) and the uncorrected recovery is never reached.
        const j1e = target.key === J1E_COMPLETED_TAKE_KEY && target.runId === '50509789181' && target.attempt === 1 && target.leg === 'J1.e';
        if (j1e) {
            let install;
            try {
                install = await rpc('read_run_owned_j1e_recovery_install_v1', {});
            } catch {
                return no('recovery-not-installed');
            }
            if (install?.installed !== true || install.ledger !== true || install.body !== true) return no('recovery-not-installed');
        }
        // Pin first (#2225 follow-up, PO-approved): register the owner's digest for THIS exact target and require the database
        // to confirm it is pinned with this same digest (`pinned: true`, first time or `repeated`). Any other answer — another
        // digest already pinned, malformed, unknown target, or an error — holds with no recovery call. Write-once in SQL.
        let pinned;
        try {
            pinned = await rpc('register_run_owned_start_recovery_pin_v1', { p_target: target.key, p_owner_digest: pin });
        } catch {
            return no('pin-unconfirmed');
        }
        if (pinned?.pinned !== true) return no('pin-unconfirmed');
        try {
            receipt = j1e
                ? await rpc('recover_run_owned_j1e_completed_take_v1', { p_owner_digest: pin })
                : await rpc('recover_run_owned_interrupted_start_v1', { p_target: target.key, p_owner_digest: pin });
        } catch {
            try {
                receipt = await read();
            } catch {
                return no('receipt-unreadable');
            }
        }
    }
    if (receipt?.status !== 'CLEARED') return buildRunOwnedStartRecoveryReport({ target, receipt });
    // Repair mode that found the receipt already committed never learned the pin: it holds rather than guess.
    if (!DIGEST.test(pin ?? '')) return no('repin-pin-unknown');
    let ref;
    try {
        ref = await rpc('read_run_owned_start_recovery_account_v1', { p_target: target.key, p_owner_digest: pin });
    } catch {
        return no('account-ref-unreadable');
    }
    if (ref?.status !== 'CLEARED' || ref.target !== target.key || ref.runId !== target.runId || ref.attempt !== target.attempt
        || ref.leg !== target.leg || !UUID.test(String(ref.accountId ?? ''))) return no('account-ref-invalid');
    if (runOwnedAccountDigest({ ...target, userId: ref.accountId }) !== pin) return no('identity-input-mismatch');
    let account;
    try {
        account = await getUserById(ref.accountId);
    } catch {
        account = { status: 'error' };
    }
    return buildRunOwnedStartRecoveryReport({ target, receipt, account });
}

/**
 * #2225 wiring: the recovery producer's adapter from a real supabase-js service-role client. `rpc` throws on any database
 * error (the collector then re-reads or refuses); `getUserById` maps the real Auth admin answer through the strict
 * authLookupStatus. `target` is the nightly-recovery-record target; the database key is `<occurrence key>/<leg>`.
 */
export async function collectRunOwnedStartRecoveryFromAdmin({ admin, pin, repinFrom, target, occurrenceKey } = {}) {
    if (!admin || typeof admin.rpc !== 'function' || typeof admin.auth?.admin?.getUserById !== 'function' || !target
        || typeof occurrenceKey !== 'string' || occurrenceKey.length === 0) return { cleared: false, reason: 'collector-unbound' };
    const rpc = async (name, args) => {
        const { data, error } = await admin.rpc(name, args);
        if (error) throw new Error('rpc-error');
        return data;
    };
    const getUserById = async (id) => authLookupStatus(await admin.auth.admin.getUserById(id), id);
    return collectRunOwnedStartRecovery({ target: { key: `${occurrenceKey}/${target.leg}`, runId: target.runId,
        attempt: target.attempt, leg: target.leg }, pin, repinFrom, rpc, getUserById });
}

/** One content-free line for the producer's log: the report's counts, or the refusal reason. Never an id or a pin. */
export function runOwnedStartRecoveryLine(result) {
    if (result?.cleared === true && result.report?.status === 'CLEARED')
        return `nightly leg recovery: mode=delete status=CLEARED found=${result.report.found} deleted=${result.report.deleted} remaining=${result.report.remaining}`;
    return `nightly leg recovery: mode=delete status=HOLD reason=${/^[a-z-]{1,48}$/.test(result?.reason ?? '') ? result.reason : 'unknown'}`;
}
