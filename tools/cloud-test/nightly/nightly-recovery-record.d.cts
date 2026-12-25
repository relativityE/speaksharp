export interface NightlyLegRecoveryTarget {
    readonly slot: string; readonly runId: string; readonly attempt: number; readonly leg: string;
    readonly sourceSha: string; readonly servedSha: string; readonly accountLabel: string;
    /** A manual occurrence is bound only under its own run key. */
    readonly manual?: boolean;
    /** Only J1AB_RECOVERY_TARGET: its ended run's one stopped take is closed as a synthetic discard before the guarded delete. */
    readonly stoppedTake?: 'synthetic-discard';
    /** Only J1AB_RECOVERY_TARGET: the audited expiry of its stopped take, canonical UTC to the microsecond. */
    readonly auditedExpiresAt?: string;
    /** Only J1AB_RECOVERY_TARGET: the audited recording fence of its stopped take, canonical UTC to the microsecond. */
    readonly auditedFencedAt?: string;
    /** Only J1AB_RECOVERY_TARGET: the audited reason of that fence (1476 F1 'displaced'). */
    readonly auditedFenceReason?: string;
    /** Only J1AB_RECOVERY_TARGET: the legs one cleared recovery of its one account writes records for. */
    readonly legs?: readonly string[];
}
export const NIGHTLY_LEG_RECOVERY_TARGET: NightlyLegRecoveryTarget;
export const J1E_RECOVERY_TARGET: NightlyLegRecoveryTarget;
export const J1E_RECOVERY_SPEC: string;
export const J1AB_RECOVERY_TARGET: NightlyLegRecoveryTarget;
export const J1AB_RECOVERY_SPEC: string;
export function buildJ1abRecoveryRecords(input: {
    claim: unknown; report: unknown; recovery: { runId: string; attempt: number; sha: string };
}): Record<string, unknown>[] | null;
export function targetKey(target?: NightlyLegRecoveryTarget): string | null;
export function claimIsTarget(claim: unknown, target?: NightlyLegRecoveryTarget): boolean;
export function legAccountDigest(accountId: unknown, target?: NightlyLegRecoveryTarget): string | null;
export function buildRecoveryRecord(input: {
    claim: unknown; report: unknown; recovery: { runId: string; attempt: number; sha: string }; target?: NightlyLegRecoveryTarget;
}): Record<string, unknown> | null;
export function writeRecoveryRecord(input: {
    claim: unknown; record: unknown; api: (method: string, path: string, body?: unknown) => Promise<unknown>; target?: NightlyLegRecoveryTarget;
}): Promise<{ written: boolean | 'unconfirmed'; reason?: string; stateCommit?: string }>;
