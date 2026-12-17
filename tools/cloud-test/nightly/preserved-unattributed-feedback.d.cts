export interface PreservedUnattributedPin {
    readonly slot: string; readonly runId: string; readonly attempt: number; readonly count: number; readonly digest: string | null;
}
export const PRESERVED_UNATTRIBUTED_PIN: PreservedUnattributedPin;
export const PRESERVED_SNAPSHOT_BOUND: number;
export function preservedPinState(pin: unknown): 'disabled' | 'active' | 'malformed';
export function preservedPinMatchesTarget(pin: unknown, target: unknown): boolean;
export function digestPreservedIds(ids: readonly string[]): string;
export function judgePreservedSnapshot(answer: unknown, pin: unknown):
    { ok: true; unresolved: number; digest: string }
    | { ok: false; reason: 'feedback_error' | 'feedback_malformed' | 'feedback_read_drift' | 'feedback_set_drift' };
