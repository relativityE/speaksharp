/**
 * Run 51804393186, J1.a and J1.b (one account): the single-target recovery of the one run-owned account its J1 coaching job left
 * behind with its last take still active. Dispatched only as an `rc-gates.yml` gate-3 diagnostic single spec, from main, first
 * attempt, with the delete acknowledgement bound to this exact commit, and only under the PO's separate approval for that one
 * dispatch and for the one-time configuration of its protected pin. Never named `rwt-*`: it is not a browser journey.
 *
 * It can remove at most the ONE account J1AB_RECOVERY_TARGET names (nightly-recovery-record.cjs), whose id must hash to the
 * protected single-target pin NIGHTLY_J1AB_ACCOUNT_DIGEST. That pin is its own protected value: neither existing leg pin is read,
 * no raw identity is published, and the expected pin is never derived from the candidate here. A missing or malformed pin
 * refuses before any credential is used. Without the acknowledgement it refuses too: there is no detect mode.
 *
 * The removal is recoverNightlyLeg with that target: exact address, server-written run binding, pin, age floor, no other live
 * account of the run, the original attempt terminal, `closable` from the stopped-take reader, then the existing fail-closed
 * cleanupRunOwnedAccount recovery path, which closes the one stopped take as a synthetic discard (never a save) before the
 * ordinary guarded delete and every residue readback. Only CLEARED passes. The content-free 8-key report goes to the file the
 * protected state writer of this same run reads; it writes the J1.a and J1.b records. Prints counts and a status only.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { J1AB_RECOVERY_TARGET, claimIsTarget } from '../../tools/cloud-test/nightly/nightly-recovery-record.cjs';
import { PROTECTED_DEFAULT_BRANCH, recoveryAuthority, runOwnedDomain } from './helpers/rwtInterruptedRunRecovery';
import { j1abRecoveryInput, legRecoveryReportLine, legRecoveryVerdict, readNightlyClaim, recoverNightlyLeg, stateWriterReport } from './helpers/rwtNightlyLegRecovery';

test('remove only the audited J1 account of run 51804393186, its stopped take discarded, and prove it gone', async () => {
    test.setTimeout(900_000);
    const sha = process.env.GITHUB_SHA ?? '';
    let head = '';
    try { head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { head = ''; }
    const authority = recoveryAuthority({
        ref: process.env.GITHUB_REF ?? '', sha, head, defaultBranch: PROTECTED_DEFAULT_BRANCH,
        ack: process.env.RWT_WRITES_ACK ?? '', attempt: process.env.GITHUB_RUN_ATTEMPT ?? '',
    });
    const input = j1abRecoveryInput({ authorityOk: authority.ok, deleteAuthorized: authority.ok && authority.deleteAuthorized,
        pin: process.env.NIGHTLY_J1AB_ACCOUNT_DIGEST, reportFile: process.env.NIGHTLY_RECOVERY_REPORT_FILE,
        hasUrl: (process.env.SUPABASE_URL ?? '') !== '', hasServiceRole: (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '') !== '' });
    if (!input.ok) throw new Error(input.message);
    const claim = await readNightlyClaim(fetch, J1AB_RECOVERY_TARGET);
    if (!claimIsTarget(claim, J1AB_RECOVERY_TARGET)) throw new Error('HOLD: the nightly state claim is not run 51804393186; no credential was used');
    const admin = createClient(process.env.SUPABASE_URL ?? '', process.env.SUPABASE_SERVICE_ROLE_KEY ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
    const report = await recoverNightlyLeg({
        admin: admin as never, nowMs: Date.now(), ack: process.env.RWT_WRITES_ACK ?? '', sha, domain: runOwnedDomain(process.env), claim,
        accountDigest: input.pin, target: J1AB_RECOVERY_TARGET,
    });
    console.log(legRecoveryReportLine(report));
    const verdict = legRecoveryVerdict(report);
    expect(verdict.ok, verdict.message).toBe(true);
    writeFileSync(input.reportFile, `${JSON.stringify(stateWriterReport(report))}\n`, { flag: 'wx', mode: 0o600 });
});
