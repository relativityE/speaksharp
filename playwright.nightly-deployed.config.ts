import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { devices } from '@playwright/test';

// The scheduled runner supplies its attested release and scoped environment. Do not read dotenv files
// or allow a local preview, provider debug toggle, screenshot, browser trace, or video into this job.
const liveAudio = fileURLToPath(new URL('./tests/fixtures/harvard_benchmark_16k.wav', import.meta.url));

export default defineConfig({
    testDir: './tests/live',
    testMatch: /rwt-.*\.live\.spec\.ts$/,
    outputDir: './test-results/nightly-browser',
    timeout: 300_000,
    expect: { timeout: 20_000 },
    retries: 0,
    workers: 1,
    fullyParallel: false,
    forbidOnly: true,
    reporter: [['line']],
    use: {
        baseURL: 'https://speaksharp-public.vercel.app',
        trace: 'off',
        screenshot: 'off',
        video: 'off',
    },
    projects: [{
        name: 'deployed-live-chromium',
        use: {
            ...devices['Desktop Chrome'],
            permissions: ['microphone'],
            launchOptions: {
                args: [
                    '--use-fake-ui-for-media-stream',
                    '--use-fake-device-for-media-stream',
                    '--enable-unsafe-webgpu',
                    '--disable-vulkan',
                    `--use-file-for-fake-audio-capture=${liveAudio}`,
                    '--disable-blink-features=AutomationControlled',
                    '--disable-cache',
                    '--disable-application-cache',
                    '--disk-cache-size=0',
                ],
            },
        },
    }],
});
