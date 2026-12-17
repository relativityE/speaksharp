/**
 * Single-target nightly leg recovery entry point (Sam, 12-13). Dispatched only as an `rc-gates.yml` gate-3 diagnostic single
 * spec, like `interrupted-run-recovery.live.spec.ts`, and deliberately NOT named `rwt-*`: it is not a browser journey.
 *
 * It can remove at most the ONE account the reviewed target names (tools/cloud-test/nightly/nightly-recovery-record.cjs): no
 * input selects a run, a leg or an account. Before the service-role client exists it checks the same authority as the governed
 * recovery (protected default branch, checkout HEAD = the dispatched commit, first attempt, any delete acknowledgement bound to
 * that commit) and reads the slot claim from the public nightly state ref, which must be exactly the pinned occurrence.
 * WITHOUT the delete acknowledgement it detects and HOLDs. WITH `RWT-INTERRUPTED-RUN-RECOVERY-DELETE@<sha>` naming this exact
 * commit, and only under separate PO Production authority for that dispatch, it deletes that one account through the
 * existing fail-closed `cleanupRunOwnedAccount` and proves the same identity gone; in that mode anything short of a proven
 * clear FAILS the run, missing credentials included. Prints the mode, counts and a status only.
 * It writes nothing to GitHub: the bound recovery record is written by a protected writer, not by this run.
 * #2225: in delete mode the J7.c removal goes through the committed-receipt route (runOwnedStartRecoveryReport.mjs): the
 * receipt is read first and recovery runs at most once, then the account id behind the pin is checked against the real Auth
 * admin API (strict user-not-found only). Only a CLEARED result is written, as the 8-key content-free report, to the file the
 * protected state-writer job reads from this same run; detect mode is unchanged and read-only.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { NIGHTLY_LEG_RECOVERY_TARGET, claimIsTarget, targetKey } from '../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { collectRunOwnedStartRecoveryFromAdmin, runOwnedStartRecoveryLine } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';
import { PROTECTED_DEFAULT_BRANCH, recoveryAuthority, runOwnedDomain } from './helpers/rwtInterruptedRunRecovery';
import { j7cRepinInputs, legCredentialVerdict, legRecoveryReportLine, legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg } from './helpers/rwtNightlyLegRecovery';

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
// rc-gates carries this on the existing `rwt_writes_ack` input; only the distinct, SHA-bound recovery value deletes.
const ACK = process.env.RWT_WRITES_ACK ?? '';
// The owner's protected pin of the one audited account (a digest, never the id). Supplied only at the protected execution
// step; absent here, so the route is unpinned and can only hold. Never printed.
const ACCOUNT_DIGEST = process.env.NIGHTLY_LEG_ACCOUNT_DIGEST ?? '';
// The one J7.c pin repair (20261217140000): the corrected J7.c-only digest, a separate protected value. An acknowledged delete
// requires it as the pin, with the shared value above only as the `from` of the database's checked compare-and-set; either
// missing refuses. There is no fallback to the shared value. Detect mode does not read it.
const J7C_ACCOUNT_DIGEST = process.env.NIGHTLY_J7C_ACCOUNT_DIGEST ?? '';
// The producer's only output: the CLEARED report for the state writer of this same run (a runner temp path from rc-gates).
const REPORT_FILE = process.env.NIGHTLY_RECOVERY_REPORT_FILE ?? '';

const checkoutHead = (): string => {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    } catch {
        return '';
    }
};

test.describe('Nightly leg recovery (single target, governed)', () => {
    test('detect the one pinned leg account; remove it only with the SHA-bound ack and prove it gone', async () => {
        test.setTimeout(900_000);
        const sha = process.env.GITHUB_SHA ?? '';
        // Before any credential is touched: first workflow attempt only, default branch, HEAD = dispatch SHA, any delete ack
        // bound to that SHA, and the state ref's claim equal to the pinned occurrence.
        const authority = recoveryAuthority({
            ref: process.env.GITHUB_REF ?? '', sha, head: checkoutHead(), defaultBranch: PROTECTED_DEFAULT_BRANCH, ack: ACK,
            attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',
        });
        if (!authority.ok) throw new Error(`HOLD: nightly leg recovery authority refused (${authority.reason}); no credential was used`);
        const claim = await readNightlyClaim();
        if (!claimIsTarget(claim)) throw new Error('HOLD: the nightly state claim is not the pinned occurrence; no credential was used');
        if (authority.deleteAuthorized && REPORT_FILE === '') throw new Error('HOLD: no recovery report file for the state writer; no credential was used');
        // An acknowledged delete without both J7.c repair inputs fails here, before any credential, client or collector call.
        const repin = j7cRepinInputs({ j7c: J7C_ACCOUNT_DIGEST, shared: ACCOUNT_DIGEST });
        if (authority.deleteAuthorized && !repin.ok) throw new Error(repin.message);
        // Missing credentials skip a detect-only run, and FAIL an acknowledged delete run: it must never end as a skip.
        const credentials = legCredentialVerdict({ deleteAuthorized: authority.deleteAuthorized, hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });
        if (credentials.action === 'fail') throw new Error(credentials.message);
        test.skip(credentials.action !== 'run', credentials.message);
        const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
        if (authority.deleteAuthorized) {
            if (!repin.ok) throw new Error(repin.message);
            const recovered = await collectRunOwnedStartRecoveryFromAdmin({ admin, pin: repin.pin, repinFrom: repin.repinFrom, target: NIGHTLY_LEG_RECOVERY_TARGET, occurrenceKey: targetKey() });
            console.log(runOwnedStartRecoveryLine(recovered));
            expect(recovered.cleared, runOwnedStartRecoveryLine(recovered)).toBe(true);
            writeFileSync(REPORT_FILE, `${JSON.stringify(recovered.report)}\n`, { flag: 'wx', mode: 0o600 });
            return;
        }
        const report = await recoverNightlyLeg({
            admin: admin as never, nowMs: Date.now(), ack: authority.deleteAuthorized ? ACK : '', sha, domain: runOwnedDomain(process.env), claim,
            accountDigest: ACCOUNT_DIGEST || null,
        });
        console.log(legRecoveryReportLine(report));
        // With the delete acknowledgement, only a proven clear passes: a hold, an empty lookup or an unproven readback fails the
        // run so it can never look like a recovery. Without it the run only detects and a hold is an outcome.
        const verdict = legRecoveryVerdict(report);
        expect(verdict.ok, verdict.message).toBe(true);
    });
});
