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
/**
 * J5.b — the last status that ANSWERED whether the Private model is usable on this device. `idle` answers nothing: it is
 * both the page's seed before the availability pulse reports and the at-rest state after a take or a teardown. So a
 * presented `idle` is only a warm Start when the last answer was `ready` (see `privateAvailability`). Kept for the page's
 * lifetime, so a return to the session page after a take is still a warm Start without waiting for a new check.
 */
const AVAILABILITY_ANSWERS = new Set(['ready', 'download-required', 'init-failed', 'error']);
let lastAvailabilityAnswer: string | null = null;
/**
 * #11 (PO, Dec 23) — WHERE A `loading` MODEL COMES FROM. `loading` covers a load from this device's cache, a mic
 * activation and a real download alike, and the mic card labelled all three "Downloading". Only the publisher knows which:
 * `download` when the availability probe found the model missing before this load, otherwise unknown (`null`). A
 * presentation may say "Downloading" only for `download`; anything else is "Preparing". Cleared by every non-`loading`
 * publication, so it never outlives the load it describes.
 */
export type PageModelLoadSource = 'download';
let loadSource: PageModelLoadSource | null = null;

/** The page's current model status (null before anything was published). */
export const pageModelStatus = (): string | null => status;

/** The last published status that answered Private availability (null before any did). */
export const lastPageModelAvailabilityAnswer = (): string | null => lastAvailabilityAnswer;

/** Where the current `loading` model comes from: `download` only for a real download, otherwise null (see above). */
export const pageModelLoadSource = (): PageModelLoadSource | null => loadSource;

/** Increments on every publication, by any writer: a snapshot of it tells whether anything was published since. */
export const pageModelStatusGeneration = (): number => generation;

/** Record the page's model status and project it to the `data-model-status` signal. */
export function publishPageModelStatus(next: string, source: PageModelLoadSource | null = null): void {
    status = next;
    loadSource = next === 'loading' ? source : null;
    generation += 1;
    if (AVAILABILITY_ANSWERS.has(next)) lastAvailabilityAnswer = next;
    if (typeof document !== 'undefined') document.documentElement.setAttribute('data-model-status', next);
}

/** Test isolation only: forget the published status (the projected attribute is the test's own to clear). */
export function resetPageModelStatusForTests(): void {
    status = null;
    generation = 0;
    lastAvailabilityAnswer = null;
    loadSource = null;
}
