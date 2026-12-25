export class StepTimedOut extends Error {}
/**
 * Runs one step under a time limit, so a browser or model that stops responding ends as a named failure, never a silent wait.
 * It only stops WAITING: the caller must close whatever the step was using before it starts anything else.
 */
export async function withLimit<T>(label: string, ms: number, step: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  let timer: NodeJS.Timeout | undefined, cancel: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(step),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StepTimedOut(`STEP_TIMED_OUT:${label} (no answer after ${ms / 1000} s)`)), ms);
        cancel = () => reject(signal!.reason);
        signal?.addEventListener('abort', cancel, { once: true });
      }),
    ]);
  } finally { clearTimeout(timer); if (cancel) signal?.removeEventListener('abort', cancel); }
}
