/**
 * Turn-key STT browser proof (PO directive 2026-12-01): runs ONLY the self-building, network-isolated real-worker specs.
 * They build this checkout's app themselves and serve it on their own loopback port, so no shared E2E server is started.
 */
import { defineConfig } from '@playwright/test';
import { getChromeWithMic } from './playwright.base.config';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: ['**/j7c-real-worker-isolated.e2e.spec.ts', '**/turnkey-stt-real-worker.e2e.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: [['list']],
  use: { ...getChromeWithMic(), trace: 'retain-on-failure', video: 'off' },
});
