import type { Browser, BrowserType, LaunchOptions } from 'playwright';
import { StepTimedOut, withLimit } from './step-limit';

/** The evaluator closes its own browser on Ctrl-C. Playwright's handler would end the process before the other cleanup. */
export const launchOwned = (type: Pick<BrowserType, 'launch'>, options: LaunchOptions): Promise<Browser> =>
  type.launch({ ...options, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });

/** Closes a browser that may still be starting, or whose page no longer answers. Returns only once it is really closed. */
export async function closeBrowser(launching: Promise<Browser> | null, release: (() => Promise<unknown>) | null, releaseMs = 10_000): Promise<void> {
  try {
    // Closing the browser frees a page that hangs, so only a refusal it reports itself is a failure.
    if (release) await withLimit('release', releaseMs, release).catch(error => { if (!(error instanceof StepTimedOut)) throw error; });
  } finally { await (await launching?.catch(() => null))?.close(); }
}
