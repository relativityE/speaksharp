/**
 * Run-wide nightly inventory entry point (PO 12-15). Dispatched only as an `rc-gates.yml` gate-3 diagnostic single spec, like
 * `nightly-leg-recovery.live.spec.ts`, and deliberately NOT named `rwt-*`: it is not a browser journey.
 *
 * READ-ONLY. It counts what remains on Production of the ONE reviewed occurrence
 * (nightly-run-inventory-claim.cjs NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET): no input selects a run, and no
 * acknowledgement can make it delete, repair or write. Before the service-role client exists it requires the protected
 * default branch, checkout HEAD = the dispatched commit and the first workflow attempt, and reads the slot claim its own
 * workflow preflight verified (a receipt bound to this run, attempt and commit; the GitHub token stays in that step), which
 * must be exactly the pinned occurrence. Missing credentials FAIL the run (a skip could be
 * read as "found nothing"). It prints one content-safe line (public run id, counts, journey labels, literal reasons; never an
 * account id, an address or a row) and passes only on CLEARED: RESIDUE and UNREADABLE are honest outcomes that fail it.
 * It writes nothing to GitHub. This run already has a cleanup record; a zero diagnostic is not a recovery or an admission receipt.
 */
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { claimIsInventoryTarget } from '../../tools/cloud-test/nightly/nightly-run-inventory-record.cjs';
import { NIGHTLY_RUN_INVENTORY_DIAGNOSTIC_TARGET as target } from '../../tools/cloud-test/nightly/nightly-run-inventory-claim.cjs';
import { PROTECTED_DEFAULT_BRANCH, recoveryAuthority } from './helpers/rwtInterruptedRunRecovery';
import { inventoryNightlyRun, readRunInventoryClaim, runInventoryCredentialVerdict, runInventoryReportLine, runInventoryTokenVerdict, runInventoryVerdict } from './helpers/rwtNightlyRunInventory';

const SUPABASE_URL = process.env.SUPABASE_URL ?? '';
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

const checkoutHead = (): string => {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    } catch {
        return '';
    }
};

test.describe('Nightly run inventory (read-only, pinned occurrence)', () => {
    test('count what remains of the pinned nightly run; pass only when nothing does', async () => {
        test.setTimeout(600_000);
        const sha = process.env.GITHUB_SHA ?? '';
        // Before any credential is touched: first workflow attempt only, default branch, HEAD = dispatch SHA. The
        // acknowledgement is the empty literal: this entry point has no delete mode to authorize.
        const authority = recoveryAuthority({
            ref: process.env.GITHUB_REF ?? '', sha, head: checkoutHead(), defaultBranch: PROTECTED_DEFAULT_BRANCH, ack: '',
            attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',
        });
        if (!authority.ok) throw new Error(`HOLD: nightly run inventory authority refused (${authority.reason}); no credential was used`);
        const tokens = runInventoryTokenVerdict(process.env);
        if (!tokens.ok) throw new Error(`HOLD: this process holds a GitHub token (${tokens.reason}); no credential was used`);
        const run = { runId: process.env.GITHUB_RUN_ID ?? '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha };
        const verified = readRunInventoryClaim(process.env.NIGHTLY_RUN_INVENTORY_CLAIM_FILE ?? '', run, target);
        if (!verified.ok) throw new Error(`HOLD: the nightly state claim was not verified (${verified.reason}); no credential was used`);
        const claim = verified.claim;
        if (!claimIsInventoryTarget(claim, target)) throw new Error('HOLD: the nightly state claim is not the pinned occurrence; no credential was used');
        const credentials = runInventoryCredentialVerdict({ hasUrl: SUPABASE_URL !== '', hasServiceRole: SERVICE_ROLE !== '' });
        if (!credentials.ok) throw new Error(credentials.message);
        const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
        const report = await inventoryNightlyRun({ admin: admin as never, claim, target });
        console.log(runInventoryReportLine(report, run));
        const verdict = runInventoryVerdict(report);
        expect(verdict.ok, verdict.message).toBe(true);
    });
});
