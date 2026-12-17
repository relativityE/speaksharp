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
 */
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { claimIsTarget } from '../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { PROTECTED_DEFAULT_BRANCH, recoveryAuthority, runOwnedDomain } from './helpers/rwtInterruptedRunRecovery';
import { legCredentialVerdict, legRecoveryReportLine, legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg } from './helpers/rwtNightlyLegRecovery';

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
// rc-gates carries this on the existing `rwt_writes_ack` input; only the distinct, SHA-bound recovery value deletes.
const ACK = process.env.RWT_WRITES_ACK ?? '';
// The owner's protected pin of the one audited account (a digest, never the id). Supplied only at the protected execution
// step; absent here, so the route is unpinned and can only hold. Never printed.
const ACCOUNT_DIGEST = process.env.NIGHTLY_LEG_ACCOUNT_DIGEST ?? '';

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
        // Missing credentials skip a detect-only run, and FAIL an acknowledged delete run: it must never end as a skip.
        const credentials = legCredentialVerdict({ deleteAuthorized: authority.deleteAuthorized, hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });
        if (credentials.action === 'fail') throw new Error(credentials.message);
        test.skip(credentials.action !== 'run', credentials.message);
        const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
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
