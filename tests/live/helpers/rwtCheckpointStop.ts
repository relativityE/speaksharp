/**
 * A nightly that was asked for named checks only stops its journey once those checks, and the account checks they rest on, are on
 * the receipt. The nightly's launcher names the receipt steps (tools/cloud-test/nightly/checkpoint-steps.cjs, from the verified
 * plan). With no list, which is every full nightly, nothing here does anything.
 *
 * A journey calls `stopAtCheckpoint` only between its steps, where no take is recording or saving. The stop then takes the
 * journey's ordinary way out: the same finalization settles coaching, deletes the account and writes the receipt. A step that the
 * finalization itself records is never on the receipt yet, so a check that rests on one always gets the whole journey.
 */
export const CHECKPOINT_STEPS_ENV = 'RWT_CHECKPOINT_STEPS';

export class CheckpointReached extends Error {
    constructor(readonly nextStep: string) {
        super(`the selected checks were recorded before "${nextStep}"`);
        this.name = 'CheckpointReached';
    }
}

/** The steps to wait for, or null when none were named. A list that cannot be read is an error, never "nothing to wait for". */
export function checkpointSteps(raw: string | undefined): readonly string[] | null {
    if (raw === undefined || raw === '') return null;
    let steps: unknown;
    try { steps = JSON.parse(raw); } catch { throw new Error('HOLD checkpoint: the list of selected steps is unreadable'); }
    if (!Array.isArray(steps) || steps.length === 0 || new Set(steps).size !== steps.length
        || !steps.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 120)) throw new Error('HOLD checkpoint: the list of selected steps is invalid');
    return steps as string[];
}

interface CheckpointReceipt {
    readonly rows: ReadonlyArray<{ readonly step: string }>;
    readonly meta: Record<string, string | number | boolean | null>;
}

/** Ends the journey before `nextStep` when every selected step has been recorded, whatever its verdict was. */
export function stopAtCheckpoint(receipt: CheckpointReceipt, nextStep: string, raw = process.env[CHECKPOINT_STEPS_ENV]): void {
    const steps = checkpointSteps(raw);
    if (steps === null || !steps.every((step) => receipt.rows.some((r) => r.step === step))) return;
    receipt.meta.checkpointStoppedBefore = nextStep;
    throw new CheckpointReached(nextStep);
}

/** For the journey body's `catch`: a reached checkpoint is its normal end, and anything else is still thrown. */
export function endAtCheckpoint(error: unknown): void {
    if (!(error instanceof CheckpointReached)) throw error;
}

/**
 * The verdict of an end-of-journey row that counts events from several steps, when the journey stopped early. An event is owed only once the
 * step that sends it is on the receipt (`step`). A FAIL becomes HOLD only when every event that is still owed was seen, so a lost event of a
 * step that did run stays a FAIL. A journey that was not stopped keeps its verdict.
 */
export function atCheckpoint<V extends string>(receipt: CheckpointReceipt, verdict: V,
    events: ReadonlyArray<{ readonly step: string; readonly seen: boolean }>): V | 'HOLD' {
    if (verdict !== 'FAIL' || typeof receipt.meta.checkpointStoppedBefore !== 'string') return verdict;
    return events.every((e) => e.seen || !receipt.rows.some((r) => r.step === e.step)) ? 'HOLD' : verdict;
}
