/**
 * J5.b (run 50711321071, start-control-flipped) — WHAT THE START CONTROL MAY CLAIM BEFORE PRIVATE AVAILABILITY IS KNOWN.
 *
 * The page seeds its model status as `idle` until the background availability pulse reports, and `idle` used to render
 * an enabled `mic-start` reading "Mic ready on this device". On a fresh device the pulse then reported
 * `download-required` and the same button became `Download & start recording`: a control that said "ready" and would
 * have pulled the one-time model, the undisclosed download #1415 exists to prevent.
 *
 * `idle` cannot simply mean "checking": `TranscriptionService` publishes `idle` for IDLE, CLEANING_UP and TERMINATED, so
 * it is also the post-take state of a cached model, and a warm restart must stay one press. The answer is in the LAST
 * status that answered availability (`lastPageModelAvailabilityAnswer`), not in `idle` itself:
 *   - last answer `ready`             -> `idle` is a warm Start (unchanged);
 *   - last answer `download-required` -> the model is still missing: keep offering Download & start, never "ready";
 *   - no answer yet (or a failure)    -> CHECKING: an honest status with the control disabled, bounded in time;
 *   - still no answer after the bound -> UNKNOWN: Download & start, worded as conditional. Never a dead button.
 * Any status other than `idle` is already an answer and is presented as published.
 *
 * Cloud never waits on this: the caller applies it to Private only.
 */
export const PRIVATE_AVAILABILITY_CHECKING = 'checking';
export const PRIVATE_AVAILABILITY_UNKNOWN = 'availability-unknown';
/** How long an unanswered availability check may hold the control before it becomes the conditional cold control. */
export const PRIVATE_AVAILABILITY_CHECK_BOUND_MS = 10_000;

export function presentPrivateModelStatus(
    published: string | null | undefined,
    lastAnswer: string | null | undefined,
    checkTimedOut: boolean,
): string {
    if (published && published !== 'idle') return published;
    if (lastAnswer === 'ready') return 'idle';
    if (lastAnswer === 'download-required') return 'download-required';
    return checkTimedOut ? PRIVATE_AVAILABILITY_UNKNOWN : PRIVATE_AVAILABILITY_CHECKING;
}
