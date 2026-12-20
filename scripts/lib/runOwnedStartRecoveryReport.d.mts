// Types for the #2225 J7.c recovery collector, for the TypeScript recovery entry point (tests/live/nightly-leg-recovery.live.spec.ts).
export type RunOwnedStartRecoveryReport = {
    mode: 'delete'; status: 'CLEARED'; found: 1; deleted: 1; remaining: 0; runId: string; attempt: number; leg: string;
};
// One shape (not a union) so a caller can read `report` after asserting `cleared`; `report` is present only when cleared.
export type RunOwnedStartRecoveryResult = { cleared: boolean; report?: RunOwnedStartRecoveryReport; reason?: string };
export type AuthLookup = { status: 'found' | 'not_found' | 'error' };

export const J7C_REPIN_TARGET: string;
export function runOwnedAccountDigest(input: { runId: string; attempt: number; leg: string; userId: string }): string;
export function authLookupStatus(answer: unknown, id: string): AuthLookup;
export function buildRunOwnedStartRecoveryReport(input?: { target?: unknown; receipt?: unknown; account?: AuthLookup }): RunOwnedStartRecoveryResult;
// Either `pin` (the registered owner digest) or, for the one J7.c repair only, `repinFrom` (the known wrong pin) without `pin`.
export function collectRunOwnedStartRecovery(input?: {
    target?: { key: string; runId: string; attempt: number; leg: string };
    pin?: string;
    repinFrom?: string;
    rpc?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
    getUserById?: (id: string) => Promise<AuthLookup>;
}): Promise<RunOwnedStartRecoveryResult>;
export function collectRunOwnedStartRecoveryFromAdmin(input?: {
    admin?: unknown;
    pin?: string;
    repinFrom?: string;
    target?: { runId: string; attempt: number; leg: string };
    occurrenceKey?: string | null;
}): Promise<RunOwnedStartRecoveryResult>;
export function runOwnedStartRecoveryLine(result: RunOwnedStartRecoveryResult | null | undefined): string;
