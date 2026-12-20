import { expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'url';
import { AUDIO_ARGS, preparePrivateModelIfPrompted, selectBenchmarkMode, readBenchmarkTranscript, startBenchmarkRecording, stopBenchmarkRecording } from './helpers/benchmark-utils';
import { RECORDER_BAR } from '../helpers/micControls';
import { privateBenchmarkTest as test, readPrivateBenchmarkTake } from '../helpers/longformCredentials';
import { WASHINGTON_01, washingtonLongformEvidence } from '../fixtures/stt-isomorphic/washington-speeches';

const BASE_URL = process.env.BASE_URL;
const WASHINGTON_AUDIO = fileURLToPath(new URL('../fixtures/stt-isomorphic/audio/washington_01.wav', import.meta.url));
const AUDIO_COMPLETION_MARGIN_MS = 3_000;

test.use({
  permissions: ['microphone'],
  trace: 'off',
  screenshot: 'off',
  video: 'off',
  serviceWorkers: 'block',
  baseURL: BASE_URL,
  launchOptions: {
    args: [
      ...AUDIO_ARGS,
      '--disable-gpu',
      '--disable-webgpu',
      `--use-file-for-fake-audio-capture=${WASHINGTON_AUDIO}%noloop`,
    ],
  },
});

test.describe('Private long-form timing branch proof @live', () => {
  test('captures __PRIVATE_TIMING__ on washington_01 65.8s speech', async ({ page, withPrivateBenchmarkAccount }) => {
    test.setTimeout(420_000);

    await withPrivateBenchmarkAccount(page, 'longform', async (account) => {
      account.markStage('session');
      await page.getByTestId('practice-card-freeform').click();
      await expect(page).toHaveURL(/\/session/, { timeout: 45_000 });
      await account.assertSurface();
      account.markStage('start');
      await selectBenchmarkMode(page, 'private');
      const setup = await preparePrivateModelIfPrompted(page, 180_000, { beforeClick: account.beforeCapture, awaitPrivateSetupState: true });
      if (!setup.recordingAlreadyStarted) {
        await startBenchmarkRecording(page, 'private-longform', 30_000, { beforeClick: account.beforeCapture });
      }
      account.recordCapture();
      const recordingStartedAt = Date.now();
      await expect(page.getByTestId(RECORDER_BAR)).toBeVisible({ timeout: 60_000 });

      account.markStage('partial');
      await waitForNonPlaceholderTranscript(page);
      const elapsedSinceStartMs = Date.now() - recordingStartedAt;
      await page.waitForTimeout(Math.max(
        0,
        WASHINGTON_01.metadata.durationSec * 1000 + AUDIO_COMPLETION_MARGIN_MS - elapsedSinceStartMs,
      ));

      account.markStage('save');
      await stopBenchmarkRecording(page, 'private-longform-washington', 90_000);

      const { transcript: selectedForSave } = await readPrivateBenchmarkTake(page, account);
      account.markStage('coverage');
      const { score: scored, coverage } = washingtonLongformEvidence(selectedForSave);
      if (coverage.verdict === 'NOT_SET') {
        throw new Error('Run INVALID (no_scored_saved_words) for private-longform-washington. No WER artifact is written.');
      }
      if (scored.wer === null) {
        throw new Error(
          'Run INVALID (unmeasurable_reference) for private-longform-washington: the ground-truth ' +
          'reference normalized to zero words. No WER is computed and no artifact is written.'
        );
      }
      account.markStage('timing');
      const timing = await page.evaluate(() => {
        const raw = (window as typeof window & { __PRIVATE_TIMING__?: Record<string, unknown> }).__PRIVATE_TIMING__;
        const duration = (key: string): number | null => {
          const value = raw?.[key];
          return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
        };
        return { finalizeDecodeMs: duration('finalizeDecodeMs'), utteranceSeconds: duration('utteranceSeconds'),
          timeToFirstProvisionalMs: duration('timeToFirstProvisionalMs') };
      });
      expect(timing.finalizeDecodeMs, 'private decoder exposes measured finalize duration').not.toBeNull();
      account.markStage('coverage');
      expect(coverage.verdict, 'exactly one opening, middle and tail in order').toBe('PASS');
      return {
        release: account.release, fixture: WASHINGTON_01.id, fixtureSeconds: WASHINGTON_01.metadata.durationSec,
        ...timing, referenceWords: scored.referenceWords, substitutions: scored.substitutions, deletions: scored.deletions,
        insertions: scored.insertions, wer: Number(scored.wer.toFixed(4)), scoringTrack: scored.track,
        normalizationVersion: scored.normalizationVersion, coverage,
      };
    });
  });
});

async function waitForNonPlaceholderTranscript(page: Page) {
  await expect.poll(async () => {
    const read = await readBenchmarkTranscript(page);
    return read.ok && !/words appear here|listening|no speech|start recording/i.test(read.text)
      && read.text.trim().split(/\s+/).filter(Boolean).length >= 3;
  }, { timeout: 120_000, intervals: [1_000, 2_000, 5_000], message: 'non-placeholder partial transcript appeared' }).toBe(true);
}
