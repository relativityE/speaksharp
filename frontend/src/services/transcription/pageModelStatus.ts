/**
 * J7.a (Codex P1 on #2103) — the page's Private model status as APPLICATION STATE.
 *
 * `data-model-status` on <html> is an observable signal (see `frontend/src/e2e/signalContract.ts`): it is written from
 * here and never read back to decide behavior. Every writer — the owning TranscriptionService's state listener and
 * useSessionLifecycle's foreground-return failure — publishes through `publishPageModelStatus`, so this module holds the
 * authoritative value and a publication generation. A Start refused at the microphone restores the status it snapshotted
 * here, and a refusal that arrives after any newer publication (a newer generation) is late and changes nothing.
 */
let status: string | null = null;
let generation = 0;

/** The page's current model status (null before anything was published). */
export const pageModelStatus = (): string | null => status;

/** Increments on every publication, by any writer: a snapshot of it tells whether anything was published since. */
export const pageModelStatusGeneration = (): number => generation;

/** Record the page's model status and project it to the `data-model-status` signal. */
export function publishPageModelStatus(next: string): void {
    status = next;
    generation += 1;
    if (typeof document !== 'undefined') document.documentElement.setAttribute('data-model-status', next);
}

/** Test isolation only: forget the published status (the projected attribute is the test's own to clear). */
export function resetPageModelStatusForTests(): void {
    status = null;
    generation = 0;
}
