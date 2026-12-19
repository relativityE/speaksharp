export interface PrivateProofLookupTarget { readonly runId: string; readonly attempt: number; readonly sourceSha: string }
export interface PrivateProofLookupReport {
    status: 'NONE_FOUND' | 'ONE_OWNED' | 'HOLD_POSSIBLE_ORPHAN' | 'HOLD_AMBIGUOUS' | 'HOLD_NO_TARGET' | 'UNREADABLE';
    runId: string; attempt: number; scanned: number; owned: number; addressOnly: number; conflicting: number;
}
type Verdict = { ok: true } | { ok: false; reason: string };
export const PRIVATE_PROOF_LOOKUP_TARGET: PrivateProofLookupTarget | null;
export function proofBinding(target: unknown): Record<string, string> | null;
export function verifyProofRun(params?: { fetchImpl?: unknown; token?: string; target?: unknown }): Promise<Verdict>;
export function runLookupPreflight(params?: { env?: Record<string, string | undefined>; argv?: string[]; fetchImpl?: unknown; fs?: unknown; execFileSync?: unknown; target?: unknown }): Promise<{ ok: boolean; reason: string }>;
export function verifyLookupReceipt(text: unknown, run: unknown, target?: unknown): Verdict;
export function lookupProofAccounts(params: { users: unknown; complete: unknown; target?: unknown }): PrivateProofLookupReport;
export function lookupVerdict(report: PrivateProofLookupReport): { ok: boolean; message: string };
export function lookupReportLine(report: PrivateProofLookupReport, producedBy: { runId: string; attempt: string; sha: string }): string;
