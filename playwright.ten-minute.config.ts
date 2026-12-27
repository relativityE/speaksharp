/**
 * The ten-minute take, on this computer only: `playwright test --config=playwright.ten-minute.config.ts`. About 15 minutes of real
 * time, so no other config, CI lane or nightly leg collects `tests/local`.
 */
import { defineConfig } from '@playwright/test';
import { getChromeWithMic } from './playwright.base.config';

export default defineConfig({
  testDir: './tests/local',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 1_800_000,
  reporter: [['list']],
  use: { ...getChromeWithMic(), trace: 'off', video: 'off' },
});
