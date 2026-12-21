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
 *   - no answer yet (or a failure)    -> CHECKING: an honest status with the control disabled, while the check runs;
 *   - the check ended with no answer  -> UNKNOWN: Download & start, worded as conditional. Never a dead button.
 * Any status other than `idle` is already an answer and is presented as published.
 *
 * Cloud never waits on this: the caller applies it to Private only.
 */
export const PRIVATE_AVAILABILITY_CHECKING = 'checking';
export const PRIVATE_AVAILABILITY_UNKNOWN = 'availability-unknown';

/**
 * `checkSettled` is the page's existing availability check finishing: the warm-up pulse that stops at DOWNLOAD_REQUIRED
 * on a miss (`TranscriptionService.warmUp`). There is no separate timer. A pulse that ends without publishing an answer
 * (skipped, stale, or failed silently) leaves availability unknown, so the control becomes the conditional cold one.
 *
 * WHAT RESETS AN ANSWER. Every later answer replaces it: a probe that finds the model missing (`download-required`) or
 * a setup failure (`init-failed`, `error`) means a following `idle` is never a warm Start again until a new `ready`.
 * A page load starts with no answer. The answer is otherwise kept for the page's lifetime ON PURPOSE: returning to
 * the session page runs no new check (the controller's warm-up does nothing without a live service), so forgetting it
 * there would turn every warm return into a conditional Download & start.
 */
export function presentPrivateModelStatus(
    published: string | null | undefined,
    lastAnswer: string | null | undefined,
    checkSettled: boolean,
): string {
    if (published && published !== 'idle') return published;
    if (lastAnswer === 'ready') return 'idle';
    if (lastAnswer === 'download-required') return 'download-required';
    return checkSettled ? PRIVATE_AVAILABILITY_UNKNOWN : PRIVATE_AVAILABILITY_CHECKING;
}
