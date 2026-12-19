/** Protected one-account J1.e recovery; no browser, no path for account selection or a second delete attempt. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { collectRunOwnedStartRecoveryFromAdmin, runOwnedStartRecoveryLine } from '../../scripts/lib/runOwnedStartRecoveryReport.mjs';
import { J1E_RECOVERY_TARGET, targetKey } from '../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { PROTECTED_DEFAULT_BRANCH, recoveryAuthority } from './helpers/rwtInterruptedRunRecovery';
import { verifyClaimReceipt } from '../../tools/cloud-test/nightly/nightly-run-inventory-claim.cjs';
import { runInventoryTokenVerdict } from './helpers/rwtNightlyRunInventory';

test('remove only the exact audited J1.e test account and verify the receipt', async () => {
    test.setTimeout(900_000);
    const sha = process.env.GITHUB_SHA ?? '';
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const authority = recoveryAuthority({
        ref: process.env.GITHUB_REF ?? '', sha, head, defaultBranch: PROTECTED_DEFAULT_BRANCH,
        ack: process.env.RWT_WRITES_ACK ?? '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',
    });
    const pin = process.env.NIGHTLY_J1E_ACCOUNT_DIGEST ?? '';
    const reportFile = process.env.NIGHTLY_RECOVERY_REPORT_FILE ?? '';
    if (!authority.ok || !authority.deleteAuthorized || !/^[a-f0-9]{64}$/.test(pin) || !reportFile)
        throw new Error('HOLD: J1.e recovery authority or protected audit pin missing');
    if (!runInventoryTokenVerdict(process.env).ok) throw new Error('HOLD: recovery process holds a GitHub token');
    const dispatch = { runId: process.env.GITHUB_RUN_ID ?? '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '', sha };
    const receipt = readFileSync(process.env.NIGHTLY_RUN_INVENTORY_CLAIM_FILE ?? '', 'utf8');
    const occurrenceKey = targetKey(J1E_RECOVERY_TARGET);
    if (!occurrenceKey || !verifyClaimReceipt(receipt, dispatch, J1E_RECOVERY_TARGET).ok)
        throw new Error('HOLD: J1.e recovery claim mismatch');
    const url = process.env.SUPABASE_URL ?? '';
    const service = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
    if (!url || !service) throw new Error('HOLD: J1.e recovery credentials missing');
    const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
    const recovered = await collectRunOwnedStartRecoveryFromAdmin({ admin, pin, target: J1E_RECOVERY_TARGET, occurrenceKey });
    const line = runOwnedStartRecoveryLine(recovered);
    console.log(line);
    expect(recovered.cleared, line).toBe(true);
    writeFileSync(reportFile, JSON.stringify(recovered.report) + '\n', { flag: 'wx', mode: 0o600 });
});
