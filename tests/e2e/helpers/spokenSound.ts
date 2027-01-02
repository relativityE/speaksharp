import { expect, type Page } from '@playwright/test';

/**
 * In test mode the app's microphone never sends a frame, so its pause detector hears nothing and a take saves no pace, as it should. A
 * spec that checks a take's pace sends sound here, to the same entry point the microphone uses; the app's own detector then measures it.
 * One frame is 0.1 s. Every fourth one is near silence, as between words, and too short to be a pause.
 */
type Runtime = Window & {
  __TRANSCRIPTION_SERVICE__?: { handleAudioData?: (frame: Float32Array) => void };
  useSessionStore?: { getState: () => { pauseMetrics: { speechSpanSeconds?: number } } };
};
const FRAME_MS = 100;

/** Speech from now on, in real time. Call it before the page opens; sound outside a take is ignored by the app. */
export async function speakThroughout(page: Page): Promise<void> {
  await page.addInitScript((frameMs) => {
    let frame = 0;
    window.setInterval(() => {
      const samples = new Float32Array(1600).fill(frame % 4 === 2 ? 0.0005 : 0.2);
      frame += 1;
      (window as Runtime).__TRANSCRIPTION_SERVICE__?.handleAudioData?.(samples);
    }, frameMs);
  }, FRAME_MS);
}

/** Speech all the way from `from` to `from + elapsedMs` on the page's fixed clock, which is left at the end. */
export async function speakUntil(page: Page, from: number, elapsedMs: number): Promise<void> {
  for (let frame = 0; frame * FRAME_MS <= elapsedMs; frame += 1) {
    await page.clock.setFixedTime(from + frame * FRAME_MS);
    await page.evaluate((level) => {
      const runtime = (window as Runtime).__TRANSCRIPTION_SERVICE__;
      if (typeof runtime?.handleAudioData !== 'function') throw new Error('the app has no way in for sound');
      runtime.handleAudioData(new Float32Array(1600).fill(level));
    }, frame % 4 === 2 ? 0.0005 : 0.2);
  }
  // The app updates its pause numbers about once a second. This is its own measurement, not a number set here.
  await expect.poll(() => page.evaluate(() => (window as Runtime).useSessionStore?.getState().pauseMetrics.speechSpanSeconds), { timeout: 15_000 })
    .toBe(elapsedMs / 1000);
}
