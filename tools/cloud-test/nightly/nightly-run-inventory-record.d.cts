export interface NightlyRunInventoryTarget {
    readonly slot: string; readonly runId: string; readonly attempt: number; readonly sourceSha: string; readonly servedSha: string;
    readonly manual?: boolean;
}
export const NIGHTLY_RUN_INVENTORY_TARGET: NightlyRunInventoryTarget;
export function claimIsInventoryTarget(claim: unknown, target?: NightlyRunInventoryTarget): boolean;
export function buildRunInventoryRecord(input: {
    claim: unknown; report: unknown; inventory: { runId: string; attempt: number; sha: string }; target?: NightlyRunInventoryTarget;
}): Record<string, unknown> | null;
export function buildPreservedInventoryRecord(input: {
    claim: unknown; report: unknown; inventory: { runId: string; attempt: number; sha: string }; target?: NightlyRunInventoryTarget;
    pin?: unknown;
}): Record<string, unknown> | null;
export function runInventoryClears(record: unknown, claim: unknown, date: string, target?: NightlyRunInventoryTarget, key?: string): boolean;
export function targetKey(target: NightlyRunInventoryTarget): string | null;
export function writeRunInventoryRecord(input: {
    claim: unknown; record: unknown; api: (method: string, path: string, body?: unknown) => Promise<unknown>; target?: NightlyRunInventoryTarget;
}): Promise<{ written: boolean | 'unconfirmed'; reason?: string; stateCommit?: string }>;
