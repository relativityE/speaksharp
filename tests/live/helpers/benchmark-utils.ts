import * as fs from 'fs';
import * as path from 'path';
import { expect, Page, TestInfo } from '@playwright/test';
import { activeHumanReflexMs } from './rwtHumanReflex';
import {
    MIC_CONTROL_BY_STATUS, RECORDER_BAR, RECORDER_STOP, MISSING_CONTROL_TIMEOUT_MS, micControlFor,
    SESSION_SHELL, SESSION_STATE_ATTR, TRANSCRIPT_CARD, TRANSCRIPT_LIVE_INDICATOR,
    TRANSCRIPT_FINALIZING_BANNER, TRANSCRIPT_HEADER_META, TRANSCRIPT_CONTENT, LIVE_TRANSCRIPT,
    LIVE_INTERIM, LIVE_CARET, DURING_STATE_LANDMARKS, RETIRED_TRANSCRIPT_IDS,
} from '../../helpers/micControls';

type BenchmarkPreconditionSnapshot = {
    label: string;
    url: string;
    title?: string;
    environmentProof?: ReleaseProofEnvironment;
    root?: {
        appReady: string | null;
        runtimeState: string | null;
        sttReady: string | null;
        modelStatus: string | null;
        sessionPersisted: string | null;
    };
    browser?: {
        hasMediaDevices: boolean;
        hasGetUserMedia: boolean;
        hasWebGPU: boolean;
        speechRecognitionName: string | null;
        speechRecognitionIsMock: boolean;
        userAgent: string;
    };
    ui?: {
        modeSelectPresent: boolean;
        modeSelectState: string | null;
        // Phase-specific: which desktop control is actually on screen, by name.
        micDownload: { present: boolean; disabled: boolean | null };
        micRetry: { present: boolean; disabled: boolean | null };
        micStart: { present: boolean; disabled: boolean | null };
        recorderBar: { present: boolean; disabled: boolean | null };
        recorderStop: { present: boolean; disabled: boolean | null };
        modelStatus: string | null;
        recordingState: string | null;
        /** Presence is reported separately from text, so absent can never masquerade as empty. */
        transcriptSurfaceFound: boolean;
        sessionState: string | null;
        profileText: string | null;
        /** Shapes only — this snapshot is published to the Actions log on success paths. */
        transcriptChars: number | null;
        transcriptWords: number | null;
        bodyTextChars: number;
    };
    runtime?: Record<string, unknown> | null;
    snapshotError?: string;
};

type ReleaseProofEnvironment = {
    url: string;
    port: number | null;
    authMode: 'real' | 'mock' | 'unknown';
    mockAuth: boolean;
    supabaseUrl?: string;
    releaseProofEligible: boolean;
    cdpSameTab: boolean | null;
    invalidReasons: string[];
    source?: 'app-runtime-config' | 'benchmark-fallback';
};

export const BENCHMARKS_PATH = path.resolve('tests/STT_BENCHMARKS.json');
export const REGRESSION_TOLERANCE = 0.02;

export const AUDIO_ARGS = [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-features=WebRtcHideLocalIpsWithMdns',
];

export function readBenchmarks() {
    return JSON.parse(fs.readFileSync(BENCHMARKS_PATH, 'utf-8'));
}

export function writeBenchmarks(data: Record<string, unknown>) {
    fs.writeFileSync(BENCHMARKS_PATH, JSON.stringify(data, null, 2));
}

export function assertNoRegression(
    engine: string,
    measuredWer: number,
    label: string,
    variant?: string,
    // Optional per-variant|device floor key, e.g. 'base_q4|webgpu'. When given and a recorded floor
    // exists, regression is checked against that specific config's floor instead of the engine-level
    // expectedAccuracy — so each model/device combo keeps its own "never regress" line.
    config?: string,
) {
    const benchmarks = readBenchmarks();
    let expectedAccuracy: number | null | undefined;

    if (engine === 'Private' && variant) {
        const entry = benchmarks.engines.Private[variant];
        const configFloor = config ? entry?.floors?.[config] : undefined;
        expectedAccuracy = configFloor ? configFloor.expectedAccuracy : entry?.expectedAccuracy;
    } else {
        expectedAccuracy = benchmarks.engines[engine]?.expectedAccuracy;
    }

    // No floor recorded yet (null/undefined) ⇒ this run ESTABLISHES the floor; nothing to regress against.
    if (expectedAccuracy == null) {
        console.log(`ℹ️  ${label}${config ? ` (${config})` : variant ? ` (${variant})` : ''}: no prior floor recorded — this run establishes it.`);
        return;
    }

    const previousCeilingWer = 1.0 - (expectedAccuracy / 100);

    if (measuredWer > previousCeilingWer + REGRESSION_TOLERANCE) {
        const errorMsg = `${label}${config ? ` (${config})` : variant ? ` (${variant})` : ''} WER REGRESSION DETECTED\n` +
            `  Previous ceiling: ${(previousCeilingWer * 100).toFixed(2)}%\n` +
            `  Measured:         ${(measuredWer * 100).toFixed(2)}%\n` +
            `  Tolerance:        ${(REGRESSION_TOLERANCE * 100).toFixed(2)}%\n`;

        if ((variant === 'webgpu' || config?.includes('webgpu')) && process.env.CI) {
            console.warn(`⚠️  ${errorMsg}`);
            console.warn('  Skipping strict failure because CI runners lack real GPUs.');
            return;
        }

        throw new Error(errorMsg + `  Run pnpm benchmark:browser locally to investigate.`);
    }
}

export async function collectBenchmarkPreconditionSnapshot(page: Page, label: string): Promise<BenchmarkPreconditionSnapshot> {
    return page.evaluate((snapshotLabel) => {
        const root = document.documentElement;
        const readPort = () => {
            if (window.location.port) {
                const parsed = Number(window.location.port);
                return Number.isFinite(parsed) ? parsed : null;
            }
            if (window.location.protocol === 'http:') return 80;
            if (window.location.protocol === 'https:') return 443;
            return null;
        };

        const modeSelect = document.querySelector('[data-testid="stt-mode-select"]') as HTMLElement | null;
        // PHASE-SPECIFIC observations. The old generic `startButton` probe reported
        // `startButtonPresent: false` for 40 minutes without ever revealing WHICH control was on screen,
        // so a first-run page sitting on a perfectly healthy `mic-download` was indistinguishable from a
        // dead page. Each desktop control is now reported by name.
        const el = (tid: string) => document.querySelector(`[data-testid="${tid}"]`) as HTMLElement | null;
        const describe = (tid: string) => {
            const node = el(tid);
            return node ? { present: true, disabled: node.hasAttribute('disabled') } : { present: false, disabled: null };
        };
        // CONTENT-FREE AT SOURCE. This snapshot is serialised straight into the Actions log by
        // `logBenchmarkPhase` on SUCCESS paths, not only on failures — so anything captured here is
        // published. While the selector was dead this field was accidentally empty; pointing it at the
        // real `live-transcript` would have turned it into recognized speech in a public log.
        // Only shapes are recorded, and presence is separate from size so absent can never read as empty.
        const liveEl = document.querySelector('[data-testid="live-transcript"]');
        const liveText = liveEl?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        const transcriptSurfaceFound = !!liveEl;
        const transcriptChars = liveEl ? liveText.length : null;
        const transcriptWords = liveEl ? (liveText ? liveText.split(/\s+/).filter(Boolean).length : 0) : null;
        const bodyTextChars = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().length;
        const profileText = document.querySelector('[data-testid="pro-badge"], [data-testid="nav-upgrade-button"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
        const debugWindow = window as Window & {
            __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown>;
            __APP_RUNTIME_CONFIG__?: {
                url?: string;
                port?: number;
                authMode?: string;
                mockAuth?: boolean;
                supabaseUrl?: string;
                releaseProofEligible?: boolean;
            };
            SpeechRecognition?: unknown;
            webkitSpeechRecognition?: unknown;
            __E2E_CONTEXT__?: boolean;
            __E2E_MOCK_SESSION__?: boolean;
            __SS_E2E__?: unknown;
            TEST_MODE?: boolean;
        };
        const speechRecognition = debugWindow.SpeechRecognition ?? debugWindow.webkitSpeechRecognition;
        const speechRecognitionName = typeof speechRecognition === 'function'
            ? speechRecognition.name
            : null;
        const port = readPort();
        const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        const mockAuth = Boolean(
            debugWindow.__E2E_CONTEXT__ ||
            debugWindow.__E2E_MOCK_SESSION__ ||
            debugWindow.__SS_E2E__ ||
            debugWindow.TEST_MODE ||
            speechRecognitionName === 'MockSpeechRecognition'
        );
        const authMode: ReleaseProofEnvironment['authMode'] = mockAuth ? 'mock' : (isLocalhost && port === 5174 ? 'real' : 'unknown');
        const invalidReasons = [
            ...(!isLocalhost ? ['not_localhost'] : []),
            ...(port !== 5174 ? [`port_${port ?? 'unknown'}_not_5174`] : []),
            ...(authMode !== 'real' ? [`auth_${authMode}`] : []),
            ...(mockAuth ? ['mock_auth_detected'] : []),
        ];
        const appRuntimeConfig = debugWindow.__APP_RUNTIME_CONFIG__;
        const appRuntimeAuthMode: ReleaseProofEnvironment['authMode'] = appRuntimeConfig?.authMode === 'real' || appRuntimeConfig?.authMode === 'mock'
            ? appRuntimeConfig.authMode
            : 'unknown';
        const appRuntimePort = typeof appRuntimeConfig?.port === 'number' && Number.isFinite(appRuntimeConfig.port)
            ? appRuntimeConfig.port
            : port;
        const appRuntimeSupabaseUrl = typeof appRuntimeConfig?.supabaseUrl === 'string'
            ? appRuntimeConfig.supabaseUrl
            : undefined;
        const appRuntimeIsLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        const appRuntimeUsesRealSupabase = appRuntimeSupabaseUrl
            ? /\.supabase\.co\/?$/.test(appRuntimeSupabaseUrl)
            : true;
        const appRuntimeInvalidReasons = appRuntimeConfig
            ? [
                ...(!appRuntimeIsLocalhost ? ['not_localhost'] : []),
                ...(appRuntimePort !== 5174 ? [`port_${appRuntimePort ?? 'unknown'}_not_5174`] : []),
                ...(appRuntimeAuthMode !== 'real' ? [`auth_${appRuntimeAuthMode}`] : []),
                ...(appRuntimeConfig.mockAuth ? ['mock_auth_detected'] : []),
                ...(!appRuntimeUsesRealSupabase ? ['supabase_not_real'] : []),
                ...(!appRuntimeConfig.releaseProofEligible ? ['app_runtime_releaseProofEligible_false'] : []),
            ]
            : [];
        const environmentProof = appRuntimeConfig
            ? {
                url: appRuntimeConfig.url || window.location.href,
                port: appRuntimePort,
                authMode: appRuntimeAuthMode,
                mockAuth: Boolean(appRuntimeConfig.mockAuth),
                supabaseUrl: appRuntimeSupabaseUrl,
                releaseProofEligible: Boolean(appRuntimeConfig.releaseProofEligible),
                cdpSameTab: true,
                invalidReasons: appRuntimeInvalidReasons,
                source: 'app-runtime-config' as const,
            }
            : {
                url: window.location.href,
                port,
                authMode,
                mockAuth,
                releaseProofEligible: invalidReasons.length === 0,
                cdpSameTab: true,
                invalidReasons,
                source: 'benchmark-fallback' as const,
            };

        return {
            label: snapshotLabel,
            url: window.location.href,
            title: document.title,
            environmentProof,
            root: {
                appReady: root.getAttribute('data-app-ready'),
                runtimeState: root.getAttribute('data-runtime-state'),
                sttReady: root.getAttribute('data-stt-ready'),
                modelStatus: root.getAttribute('data-model-status'),
                sessionPersisted: root.getAttribute('data-session-persisted'),
            },
            browser: {
                hasMediaDevices: Boolean(navigator.mediaDevices),
                hasGetUserMedia: Boolean(navigator.mediaDevices?.getUserMedia),
                hasWebGPU: Boolean('gpu' in navigator),
                speechRecognitionName,
                speechRecognitionIsMock: speechRecognitionName === 'MockSpeechRecognition',
                userAgent: navigator.userAgent,
            },
            ui: {
                modeSelectPresent: Boolean(modeSelect),
                modeSelectState: modeSelect?.getAttribute('data-state') ?? null,
                micDownload: describe('mic-download'),
                micRetry: describe('mic-retry'),
                micStart: describe('mic-start'),
                recorderBar: describe('recorder-bar'),
                recorderStop: describe('recorder-stop'),
                modelStatus: document.documentElement.getAttribute('data-model-status'),
                recordingState: document.documentElement.getAttribute('data-recording-state'),
                transcriptSurfaceFound,
                sessionState: document.querySelector('[data-testid="session-shell"]')?.getAttribute('data-session-state') ?? null,
                profileText,
                transcriptChars,
                transcriptWords,
                bodyTextChars,
            },
            runtime: typeof debugWindow.__SPEECH_RUNTIME_DEBUG__ === 'function'
                ? debugWindow.__SPEECH_RUNTIME_DEBUG__()
                : null,
        };
    }, label).catch((error) => ({
        label,
        snapshotError: error instanceof Error ? error.message : String(error),
        url: page.url(),
    }));
}

export async function logBenchmarkPhase(page: Page, phase: string) {
    const snapshot = await collectBenchmarkPreconditionSnapshot(page, phase);
    console.log(`[STT_BENCHMARK_PHASE] ${JSON.stringify(snapshot)}`);
    return snapshot;
}

export async function assertManualReleaseProofEnvironment(page: Page, label: string) {
    const snapshot = await collectBenchmarkPreconditionSnapshot(page, label);
    const proof = snapshot.environmentProof;

    if (!proof?.releaseProofEligible) {
        throw new Error(
            `INVALID_SETUP setup.env RELEASE_PROOF_INELIGIBLE ${label}\n` +
            `Manual STT release proof must run on localhost:5174 with real auth. ` +
            `localhost:5173, mock auth, test-mode builds, and wrong CDP tabs are invalid evidence.\n` +
            `${JSON.stringify(snapshot, null, 2)}`
        );
    }

    return proof;
}

export async function assertNativeSpeechRecognitionIsReal(page: Page, label: string) {
    const snapshot = await collectBenchmarkPreconditionSnapshot(page, label);
    if (snapshot.browser?.speechRecognitionIsMock) {
        throw new Error(
            `Native benchmark is using MockSpeechRecognition, which is silent by default. ` +
            `Run live Native benchmarks without VITE_TEST_MODE=true.\n${JSON.stringify(snapshot, null, 2)}`
        );
    }
}

/**
 * The mode the take will run in, checked before the harness starts it.
 *
 * #1519 (Codex P1 on 1e5420e8): on a cold account `preparePrivateModelIfPrompted` returns with the take
 * ALREADY RECORDING (the cold press consents, downloads and records). Demanding READY|IDLE then failed
 * every production proof before it reached the recording-aware start. Pass the setup result: a running
 * take must be RECORDING, anything else must be READY|IDLE — and the mode policy is enforced in both.
 */
export async function assertPreStartMode(
    page: Page,
    mode: 'native' | 'cloud' | 'private',
    { takeAlreadyRunning = false }: { takeAlreadyRunning?: boolean } = {},
) {
    try {
        await expect(async () => {
            const snapshot = await collectBenchmarkPreconditionSnapshot(page, `pre-start-${mode}`);
            const runtime = snapshot && typeof snapshot === 'object' && 'runtime' in snapshot
                ? snapshot.runtime as Record<string, unknown> | null
                : null;
            const policy = runtime?.policy as Record<string, unknown> | undefined;

            // The selector was removed by #1184; assert its state only when it is actually rendered.
            // The runtime assertions below are the real authority and are NOT conditional.
            if (snapshot.ui?.modeSelectState !== undefined && snapshot.ui?.modeSelectState !== null) {
                expect(snapshot.ui.modeSelectState, `PRE_START_MODE_STATE selector must remain ${mode}`).toBe(mode);
            }
            if (takeAlreadyRunning) {
                expect(snapshot.root?.runtimeState, 'PRE_START_MODE_STATE setup reported the cold press started the take, so the runtime must be RECORDING').toMatch(/^RECORDING$/);
            } else {
                expect(snapshot.root?.runtimeState, 'PRE_START_MODE_STATE runtime should be ready or idle before Start').toMatch(/READY|IDLE/);
            }
            expect(runtime?.controllerPreferredMode, `PRE_START_MODE_STATE controller policy must prefer ${mode}`).toBe(mode);
            expect(policy?.preferredMode, `PRE_START_MODE_STATE policy preferredMode must be ${mode}`).toBe(mode);
        }).toPass({ timeout: 15_000, intervals: [500, 1_000, 2_000] });
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `PRE_START_MODE_STATE_${mode}`);
        throw new Error(`PRE_START_MODE_STATE failed for ${mode}\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

export async function waitForBenchmarkSession(page: Page) {
    await page.goto('/session');
    try {
        await expect(page.getByTestId('stt-mode-select')).toBeVisible({ timeout: 20_000 });
        await logBenchmarkPhase(page, 'SETUP_STT_MODE_SESSION_READY');
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'benchmark-session-selector-missing');
        throw new Error(`Benchmark session precondition failed: stt-mode-select missing\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * PRIVATE-ONLY REALITY. #1184 (commit edb31d3c, "Private-only STT — resolution defanged + selector
 * removed") deleted the mode selector from the product: `stt-mode-select` survives as a testId
 * CONSTANT but no component renders it. Every caller here therefore blocked on a control that cannot
 * appear, which is what failed the #1306 production dispatch after it had already created an account.
 *
 * When the selector is absent we do NOT skip the check — that would silently drop the guarantee that
 * the run is actually Private. We assert the same invariant through the authority that still exists:
 * the resolved runtime mode. Absent selector + runtime already on the requested mode is a legitimate
 * pass; absent selector + runtime on some OTHER mode is still a hard failure.
 */
async function resolvedRuntimeMode(page: Page): Promise<string | null> {
    const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'resolved-runtime-mode');
    const runtime = snapshot && typeof snapshot === 'object' && 'runtime' in snapshot
        ? snapshot.runtime as Record<string, unknown> | null
        : null;
    const policy = runtime?.policy as Record<string, unknown> | undefined;
    return (runtime?.controllerPreferredMode as string | undefined)
        ?? (policy?.preferredMode as string | undefined)
        ?? null;
}

export async function selectBenchmarkMode(page: Page, mode: 'native' | 'cloud' | 'private') {
    const select = page.getByTestId('stt-mode-select');
    if (await select.count() === 0) {
        // RETRY, do not single-read. The runtime resolves its preferred mode asynchronously during
        // session boot, so an immediate read returns null and would fail a perfectly healthy run —
        // which is exactly what happened on production dispatch 32788632021. `assertPreStartMode`
        // polls these same fields for 15s; this must be equally patient or it becomes a race that
        // reports a product failure for a timing artifact.
        await expect(async () => {
            const resolved = await resolvedRuntimeMode(page);
            expect(resolved,
                `mode selector is absent (Private-only product), so the runtime must resolve to ${mode}`,
            ).toBe(mode);
        }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
        await logBenchmarkPhase(page, `SELECT_MODE_SELECTOR_ABSENT_RUNTIME_${mode.toUpperCase()}`);
        return;
    }
    try {
        await expect(select).toBeVisible({ timeout: 15_000 });
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `select-${mode}-selector-missing`);
        throw new Error(`Benchmark mode selection precondition failed for ${mode}: stt-mode-select missing\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
    await select.scrollIntoViewIfNeeded();

    // DIAGNOSTIC HARDENING (NOT the Gate-3 fix): make the 45s loop deadline real and classify the
    // failure mode. Previously `option.click()` had no per-action timeout, so a hung click let the
    // global 420s test timeout kill the page first (opaque "page closed"). Now: bound the click,
    // capture console errors + before/after option diagnostics, and distinguish
    // OPTION_NEVER_VISIBLE_OR_ENABLED vs CLICK_ACTIONABILITY_FAILED vs APP_NO_DATA_STATE_TRANSITION.
    const consoleErrors: string[] = [];
    const onConsole = (m: { type(): string; text(): string }) => {
        if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
    };
    const onPageError = (e: Error) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`);
    page.on('console', onConsole);
    page.on('pageerror', onPageError);

    const option = page.getByTestId(`stt-mode-${mode}`);
    const captureOptionDiag = async () => option.evaluate((element) => {
        const el = element as HTMLElement;
        const rect = el.getBoundingClientRect();
        const active = document.activeElement as HTMLElement | null;
        const banner = document.querySelector(
            '[data-testid="status-message-text"], [role="dialog"], [data-testid="private-first-run-note"]'
        ) as HTMLElement | null;
        return {
            text: el.textContent?.replace(/\s+/g, ' ').trim().slice(0, 80) ?? null,
            ariaDisabled: el.getAttribute('aria-disabled'),
            hasDisabled: el.hasAttribute('disabled'),
            hasDataDisabled: el.hasAttribute('data-disabled'),
            boundingBox: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
            selectState: document.querySelector('[data-testid="stt-mode-select"]')?.getAttribute('data-state') ?? null,
            activeElement: active ? (active.getAttribute('data-testid') ?? active.tagName) : null,
            bannerOrModal: banner?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) ?? null,
            url: window.location.href,
        };
    }).catch(() => null);

    try {
        const deadline = Date.now() + 45_000;
        let attempt = 0;
        let lastOptionState: unknown = null;

        while (Date.now() < deadline) {
            attempt++;
            await select.click({ force: true, timeout: 3_000 }).catch(() => undefined);

            const visible = await option.isVisible({ timeout: 2_000 }).catch(() => false);
            const enabled = visible
                ? await option.evaluate((element) => {
                    const htmlElement = element as HTMLElement;
                    return (
                        htmlElement.getAttribute('aria-disabled') !== 'true' &&
                        !htmlElement.hasAttribute('disabled') &&
                        !htmlElement.hasAttribute('data-disabled')
                    );
                }).catch(() => false)
                : false;

            lastOptionState = { attempt, visible, enabled };

            if (visible && enabled) {
                const preClick = await captureOptionDiag();

                // Bounded click: a hung click fails in 3s with diagnostics instead of consuming
                // the 420s global test budget.
                try {
                    await option.click({ force: true, timeout: 3_000 });
                } catch (clickError) {
                    const snapshot = await collectBenchmarkPreconditionSnapshot(page, `select-${mode}-click-failed`);
                    throw new Error(`Benchmark mode selection CLICK failed for ${mode}\n${JSON.stringify({
                        classification: 'CLICK_ACTIONABILITY_FAILED',
                        attempt, preClick, consoleErrors, snapshot,
                        error: clickError instanceof Error ? clickError.message : String(clickError),
                    }, null, 2)}`);
                }

                // Bounded transition: the click landed; if the app never flips data-state, that is
                // an APP-side transition failure (distinct from a click failure) — fail fast and
                // classified with before/after diagnostics, do NOT silently retry.
                try {
                    await expect(select).toHaveAttribute('data-state', mode, { timeout: 5_000 });
                    await logBenchmarkPhase(page, `SETUP_STT_MODE_SELECTED_${mode.toUpperCase()}`);
                    return;
                } catch (transitionError) {
                    const postClick = await captureOptionDiag();
                    const snapshot = await collectBenchmarkPreconditionSnapshot(page, `select-${mode}-no-transition`);
                    throw new Error(`Benchmark mode selection clicked but app did NOT transition to ${mode}\n${JSON.stringify({
                        classification: 'APP_NO_DATA_STATE_TRANSITION',
                        attempt, preClick, postClick, consoleErrors, snapshot,
                        error: transitionError instanceof Error ? transitionError.message : String(transitionError),
                    }, null, 2)}`);
                }
            }

            await page.keyboard.press('Escape').catch(() => undefined);
            await page.waitForTimeout(1_000);
        }

        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `select-${mode}-option-unavailable`);
        throw new Error(`Benchmark mode selection precondition failed for ${mode}: option was not selectable before 45s deadline\n${JSON.stringify({
            classification: 'OPTION_NEVER_VISIBLE_OR_ENABLED',
            lastOptionState, consoleErrors, optionDiag: await captureOptionDiag(), snapshot,
        }, null, 2)}`);
    } finally {
        page.off('console', onConsole);
        page.off('pageerror', onPageError);
    }
}

export async function waitForPrivateEngineReady(page: Page, timeout = 180_000) {
    await logBenchmarkPhase(page, 'SETUP_MODEL_PROVIDER_WAIT_START');
    try {
        await page.waitForFunction(() => {
            const root = document.documentElement;
            const runtimeState = root.getAttribute('data-runtime-state');
            const sttReady = root.getAttribute('data-stt-ready');
            const modelStatus = root.getAttribute('data-model-status');

            return (
                sttReady === 'true' ||
                runtimeState === 'RECORDING' ||
                modelStatus === 'ready'
            );
        }, undefined, { timeout });
        await logBenchmarkPhase(page, 'SETUP_MODEL_PROVIDER_READY');
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'private-engine-ready-timeout');
        throw new Error(
            `INVALID_SETUP setup.model_provider TIMEOUT private-engine-ready-timeout ` +
            `after ${timeout}ms\n${JSON.stringify(snapshot, null, 2)}\n` +
            `${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * #1835 (Sam, #1916 review hold): a caller's consent readback, run INSIDE the activation path — after every wait, the scroll,
 * the human-reflex pause and (ordinary Start) the click guard are in place, immediately before the one real click. A refusal
 * presses nothing: no click is attempted, an armed guard is still removed, and the caller's own error propagates unchanged
 * (never wrapped as a harness/product start failure). Without a hook, every path behaves exactly as before.
 */
export interface StartActivationOptions { beforeClick?: () => Promise<void> }
class BeforeClickRefusal extends Error {
    constructor(readonly original: unknown) { super('the caller refused the click before activation'); }
}
async function runBeforeClick(beforeClick: (() => Promise<void>) | undefined): Promise<void> {
    if (!beforeClick) return;
    try { await beforeClick(); } catch (error) { throw new BeforeClickRefusal(error); }
}
const reflexPause = async (): Promise<void> => {
    const reflexMs = activeHumanReflexMs();
    if (reflexMs > 0) await new Promise((resolve) => setTimeout(resolve, reflexMs));
};

export interface CaptureControlPressOptions extends StartActivationOptions {
    /** How long the control may take to be the one enabled, visible control (default 60 s). It is spent before the readback. */
    waitMs?: number;
    /** The click's own timeout, which starts only AFTER the readback (default 30 s). */
    clickTimeoutMs?: number;
}

/**
 * #1835 (Sam, #1916 review hold): ONE press of a capture-capable control that a journey presses directly — a Retry, a Start or
 * cold Download pressed outside the Start helpers, a take-over press. The caller's consent readback runs INSIDE the press,
 * immediately before the click, never as a separate statement before a locator click (whose own actionability wait and RWT
 * human-reflex pause would sit between the readback and the actual click):
 *   1. within `waitMs`, exactly ONE visible element carries one of `testIds`, and it is enabled. Not in time: the press fails
 *      with nothing read back and nothing clicked (the time already spent is never given back);
 *   2. that node is pinned and the human-reflex pause is taken explicitly (an ElementHandle click is not wrapped by the RWT
 *      reflex, so the pause still happens exactly once);
 *   3. the SAME node must still be the one enabled, visible control with its id; consent is read back (`beforeClick`); the same
 *      is required again, because the readback is a server read and can outlast the control;
 *   4. that node is clicked, with `clickTimeoutMs` starting after the readback (the readback's own time never spends it).
 * A refused readback clicks nothing and propagates as the caller's own error, unchanged. Returns the test id that was pressed.
 */
export async function pressCaptureControl(page: Page, testIds: readonly string[], opts: CaptureControlPressOptions = {}): Promise<string> {
    const waitMs = opts.waitMs ?? 60_000;
    const label = testIds.join(' or ');
    const found = await page.waitForFunction((ids: string[]) => {
        const shown = ids.flatMap((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)))
            .filter((el) => typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true }));
        if (shown.length !== 1) return false;
        const el = shown[0];
        const disabled = el instanceof HTMLButtonElement ? el.disabled : el.hasAttribute('disabled');
        return disabled ? false : el;
    }, [...testIds], { timeout: waitMs }).catch(() => null);
    const handle = found?.asElement() ?? null;
    try {
        if (!handle) throw new Error(`the ${label} control was not the one enabled control within ${waitMs} ms; nothing was pressed`);
        const pressed = await handle.evaluate((el) => el.getAttribute('data-testid'));
        if (pressed === null || !testIds.includes(pressed)) throw new Error(`the ${label} control lost its id before activation`);
        await reflexPause();
        const requireSameControl = async (): Promise<void> => {
            const identity = await handle.evaluate((el, ids: string[]) => {
                const shown = ids.flatMap((id) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)))
                    .filter((other) => typeof other.checkVisibility !== 'function' || other.checkVisibility({ visibilityProperty: true }));
                return {
                    connected: el.isConnected, control: el.getAttribute('data-testid'),
                    disabled: el instanceof HTMLButtonElement ? el.disabled : el.hasAttribute('disabled'),
                    onlyShown: shown.length === 1 && shown[0] === el,
                };
            }, [...testIds]);
            if (!identity.connected || identity.control !== pressed || identity.disabled || !identity.onlyShown) {
                throw new Error(`the ${pressed} control changed before activation (${JSON.stringify(identity)}); nothing was pressed`);
            }
        };
        await requireSameControl();
        await runBeforeClick(opts.beforeClick);
        await requireSameControl();
        await handle.click({ timeout: opts.clickTimeoutMs ?? 30_000 });
        return pressed;
    } catch (error) {
        if (error instanceof BeforeClickRefusal) throw error.original;
        throw error;
    } finally {
        await found?.dispose().catch(() => undefined);
    }
}

export class PrivateModelReadinessError extends Error {
    constructor(readonly code: 'setup-deadline' | 'setup-unobserved' | 'setup-ambiguous' | 'model-init-failed') {
        super(code);
    }
}

export async function preparePrivateModelIfPrompted(page: Page, timeout = 600_000, opts: StartActivationOptions = {}): Promise<{ recordingAlreadyStarted: boolean }> {
    // STATE-SPECIFIC CONTROL. MicCard renders a DIFFERENT testid per model state:
    //   download-required -> 'mic-download'   (aria-label "Download to start speaking")
    //   init-failed/error -> 'mic-retry'
    //   otherwise         -> 'mic-start'
    // `session-start-stop-button` is NONE of them. This helper used to click that selector, so on a
    // first-run session it waited for a control that never renders, never invoked acquisition, and
    // burned the entire test budget before failing — attempt 5 (run 32812192088) sat 40 minutes at
    // `download-required` with `startButtonPresent: false` and no CLICKED phase ever logged.
    //
    // A static "does this selector exist in source" check cannot catch this: `session-start-stop-button`
    // DOES exist elsewhere in the app. Only asserting the control that renders IN THIS STATE does.
    const deadline = Date.now() + timeout;
    const remaining = () => {
        const ms = deadline - Date.now();
        if (!Number.isFinite(ms) || ms <= 0) throw new PrivateModelReadinessError('setup-deadline');
        return ms;
    };
    const readStatus = () => page.evaluate(() => document.documentElement.getAttribute('data-model-status')).catch(() => null);
    let modelStatus = await readStatus();
    const isSettled = (state: string | null) => state === 'ready' || state === 'download-required' || state === 'init-failed' || state === 'error';
    if (!isSettled(modelStatus)) {
        let witness;
        try {
            witness = await page.waitForFunction(() => {
                const state = document.documentElement.getAttribute('data-model-status');
                return state === 'ready' || state === 'download-required' || state === 'init-failed' || state === 'error';
            }, undefined, { timeout: remaining() });
        } catch (error) {
            if (error instanceof PrivateModelReadinessError || (error instanceof Error && error.name === 'TimeoutError')) {
                throw new PrivateModelReadinessError('setup-deadline');
            }
            throw new PrivateModelReadinessError('setup-unobserved');
        }
        await witness.dispose();
        modelStatus = await readStatus();
    }
    remaining();
    if (modelStatus === 'init-failed' || modelStatus === 'error') throw new PrivateModelReadinessError('model-init-failed');
    if (modelStatus !== 'ready' && modelStatus !== 'download-required') throw new PrivateModelReadinessError('setup-unobserved');
    if (modelStatus === 'ready' && await page.locator('[data-testid="private-first-run-note"]').isVisible()) {
        throw new PrivateModelReadinessError('setup-ambiguous');
    }
    const setupNeeded = modelStatus === 'download-required';

    if (!setupNeeded) {
        await logBenchmarkPhase(page, 'SETUP_MODEL_NOT_REQUIRED_WARM_CACHE');
        return { recordingAlreadyStarted: false };
    }

    await logBenchmarkPhase(page, 'SETUP_MODEL_PROVIDER_BUTTON_VISIBLE');
    if (process.env.PRIVATE_SETUP_USER_CONSENT_REQUIRED === 'true') {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'private-setup-user-consent-required');
        throw new Error(
            `INVALID_SETUP setup.model_provider USER_CONSENT_REQUIRED private-setup-download-visible\n` +
            `Private model setup requires an explicit user click; the proof harness must not auto-download.\n` +
            `${JSON.stringify(snapshot, null, 2)}`
        );
    }

    // FAIL IN SECONDS, NOT MINUTES. A missing CTA is a harness/product mismatch, not slow work, so it
    // must not consume the run budget. Exactly one, visible and enabled.
    const downloadCta = page.getByTestId(MIC_CONTROL_BY_STATUS['download-required']);
    const ctaCount = await downloadCta.count();
    if (ctaCount !== 1) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'mic-download-cta-missing');
        throw new Error(
            `INVALID_SETUP setup.model_provider CTA_NOT_RENDERED expected exactly one '${MIC_CONTROL_BY_STATUS['download-required']}' in ` +
            `state '${String(modelStatus)}', found ${ctaCount}\n${JSON.stringify(snapshot, null, 2)}`
        );
    }
    await expect(downloadCta, 'the download CTA must be visible').toBeVisible({ timeout: MISSING_CONTROL_TIMEOUT_MS });
    await expect(downloadCta, 'the download CTA must be enabled').toBeEnabled({ timeout: MISSING_CONTROL_TIMEOUT_MS });

    await downloadCta.scrollIntoViewIfNeeded().catch(() => undefined);
    if (!opts.beforeClick) {
        await downloadCta.click({ timeout: Math.min(10_000, remaining()) });
    } else {
        // #1835: pin the CTA node, take the human-reflex pause explicitly (an ElementHandle click is not delayed by the RWT
        // reflex wrapper, so the pause still happens exactly once), re-check that the SAME node is still the one enabled
        // CTA, then read consent back and click it with nothing in between.
        const handle = await downloadCta.elementHandle({ timeout: 10_000 });
        if (!handle) throw new Error('INVALID_SETUP setup.model_provider CTA_NOT_RENDERED the download CTA disappeared before activation');
        try {
            const requireSameCta = async (): Promise<void> => {
                const identity = await handle.evaluate((element, expected) => ({
                    connected: element.isConnected, control: element.getAttribute('data-testid'),
                    disabled: element instanceof HTMLButtonElement ? element.disabled : element.hasAttribute('disabled'),
                    unique: document.querySelectorAll(`[data-testid="${expected}"]`).length === 1,
                }), MIC_CONTROL_BY_STATUS['download-required']);
                if (!identity.connected || identity.control !== MIC_CONTROL_BY_STATUS['download-required'] || identity.disabled || !identity.unique) {
                    throw new Error(`INVALID_SETUP setup.model_provider CTA_CHANGED the download CTA changed before activation (${JSON.stringify(identity)})`);
                }
            };
            await reflexPause();
            await requireSameCta();
            // Nothing wraps this helper's errors, so a refusal reaches the caller unchanged; no click follows it.
            await opts.beforeClick();
            // The readback is a server read and can take a while: the CTA must still be the same enabled node when it returns.
            await requireSameCta();
            await handle.click({ timeout: Math.min(10_000, remaining()) });
        } finally {
            await handle.dispose().catch(() => undefined);
        }
    }
    await logBenchmarkPhase(page, 'SETUP_MODEL_PROVIDER_BUTTON_CLICKED');

    // The CTA must MOVE the state within a short bounded interval. Staying at download-required means
    // acquisition was never invoked — the customer-visible "button does nothing" outcome. This is
    // seconds, not the whole model-download budget: leaving the state is near-immediate; FINISHING the
    // download is what may take minutes, and that is waited for separately below.
    await expect(async () => {
        const status = await page.evaluate(() => document.documentElement.getAttribute('data-model-status'));
        expect(status, `status must leave download-required after the CTA click (got ${String(status)})`)
            .not.toBe('download-required');
    }).toPass({ timeout: Math.min(30_000, remaining()), intervals: [250, 500, 1_000] });

    const afterClick = await page.evaluate(() => document.documentElement.getAttribute('data-model-status'));
    await logBenchmarkPhase(page, `SETUP_MODEL_STATE_AFTER_CTA_${String(afterClick).toUpperCase()}`);

    // Now wait for acquisition to COMPLETE (or fail with a named state) within the full budget.
    // Sam (6cd2a664): a model still loading when this bounded wait ends is the setup DEADLINE (a typed HOLD), never a
    // generic assertion that a wrapper would report as a product failure. Only a terminal failure state is a product FAIL.
    const TERMINAL = ['ready', 'init-failed', 'error'];
    let terminalWait: unknown = null;
    await expect(async () => {
        const status = await page.evaluate(() => document.documentElement.getAttribute('data-model-status'));
        expect(TERMINAL, `terminal model state (got ${String(status)})`).toContain(String(status));
    }).toPass({ timeout: remaining(), intervals: [1_000, 2_000, 5_000] }).catch((error: unknown) => { terminalWait = error; });
    if (terminalWait !== null) {
        const stuck = await page.evaluate(() => document.documentElement.getAttribute('data-model-status')).catch(() => undefined);
        if (stuck !== undefined && !TERMINAL.includes(String(stuck))) throw new PrivateModelReadinessError('setup-deadline');
        throw terminalWait;
    }

    const finalStatus = await page.evaluate(() => document.documentElement.getAttribute('data-model-status'));
    if (finalStatus === 'init-failed' || finalStatus === 'error') throw new PrivateModelReadinessError('model-init-failed');
    if (finalStatus !== 'ready') {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `private-model-${finalStatus}`);
        throw new Error(
            `INVALID_SETUP setup.model_provider MODEL_NOT_READY terminal state '${String(finalStatus)}'\n` +
            `${JSON.stringify(snapshot, null, 2)}`
        );
    }
    // #1416 — SETUP MAY ALREADY HAVE STARTED THE TAKE, AND ASSERTING `mic-start` DENIES IT.
    //
    // This used to read `await expectMicControlForState(page, 'ready')`, on the premise stated in its
    // own comment: "the journey continues at `ready`, so the START control must now be the rendered
    // one." That premise died with #1415/#1416. The CTA pressed above is ONE activation that consents,
    // downloads AND records, so when acquisition completes the held intent resumes,
    // `SessionDuringState` replaces `MicCard`, and `mic-start` correctly stops existing. The canary hit
    // exactly this on Production: `RECORDING 01:55` with no `mic-start` in the DOM (run 35646081865).
    //
    // Two rules, both learned the expensive way on this ticket:
    //   1. press only the control the CURRENT state renders (this helper already did);
    //   2. after pressing, wait on PRODUCT STATE — never on the continued existence of that control.
    //
    // PM RETURN on `b0695d14a` (P1) — ON THE COLD PATH, ONLY A RUNNING TAKE IS SUCCESS.
    //
    // This used to settle on "a running take OR an enabled start control" and report which. But the
    // cold press is ONE activation that downloads AND starts the take. An enabled, idle Start after it
    // is a FAILED automatic resume — the product regression this proof exists to catch — and reporting
    // it as `recordingAlreadyStarted: false` let the consumer press Start a second time and pass.
    //
    // So wait (Consultant condition on `76876df3`: a terminal outcome, never a snapshot — `mic-start`
    // is briefly rendered-but-disabled before the recorder replaces it) for the running take alone, and
    // otherwise fail with the named status and the content-safe precondition snapshot. Nothing here, and
    // nothing after it, may press Start: the journey ends in setup. The WARM path (no setup click)
    // returned above; there an enabled Start is correct and `startBenchmarkRecording` presses it once.
    const runningTake = page.getByTestId(RECORDER_STOP);
    try {
        await expect(runningTake, 'the cold press must start the take').toBeVisible({ timeout: MISSING_CONTROL_TIMEOUT_MS });
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, 'setup-ready-cold-start-did-not-record');
        throw new Error(
            `INVALID_SETUP COLD_START_DID_NOT_RECORD state 'ready' after the one cold press, but no take is running ` +
            `(an idle Start here is a failed automatic resume, never a second press)\n` +
            `${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`
        );
    }
    const recordingAlreadyStarted = true;
    await logBenchmarkPhase(page, 'SETUP_MODEL_PROVIDER_READY_TAKE_RUNNING');
    return { recordingAlreadyStarted };
}

/**
 * Assert the control the map names for `status` is rendered and actionable, and that the OTHER primary
 * controls are not — the desktop states are mutually exclusive. Fails in seconds by construction.
 */
export async function expectMicControlForState(page: Page, status: string) {
    const expected = micControlFor(status);
    if (!expected) throw new Error(`INVALID_SETUP no actionable control is defined for state '${status}'`);
    const control = page.getByTestId(expected);
    try {
        await expect(control, `state '${status}' must render '${expected}'`)
            .toBeVisible({ timeout: MISSING_CONTROL_TIMEOUT_MS });
        await expect(control, `'${expected}' must be enabled in state '${status}'`)
            .toBeEnabled({ timeout: MISSING_CONTROL_TIMEOUT_MS });
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `mic-control-missing-${status}`);
        throw new Error(
            `INVALID_SETUP CONTROL_NOT_RENDERED state '${status}' requires '${expected}'\n` +
            `${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`
        );
    }
    return control;
}

export async function expectBenchmarkRecordingStarted(page: Page, label: string) {
    try {
        // PROVE RECORDING THROUGH RENDERED STATE. start/stop are SPLIT (#1222/#1231): the `during` slot
        // REPLACES MicCard with RecorderBar. There is no combined toggle and no `data-recording`
        // attribute on any desktop control, so the old attribute wait could only ever time out and fall
        // through to a stale `aria-label="Stop Recording"` probe — RecorderBar's stop button is labelled
        // "■ Stop". Both signals were dead; the fallback merely hid the first one's failure.
        await expect(page.getByTestId(RECORDER_BAR), `${label}: the recorder bar must replace the mic card`)
            .toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId(RECORDER_STOP), `${label}: the stop control must be actionable`)
            .toBeEnabled({ timeout: MISSING_CONTROL_TIMEOUT_MS });
        // The `before` control must be GONE — a page showing both is not a recording page.
        await expect(page.getByTestId(MIC_CONTROL_BY_STATUS.ready), `${label}: the start control must be replaced`)
            .toHaveCount(0, { timeout: MISSING_CONTROL_TIMEOUT_MS });
        // Runtime state when the app exposes it: rendered state is necessary, not sufficient.
        const runtime = await page.evaluate(
            () => document.documentElement.getAttribute('data-recording-state'),
        ).catch(() => null);
        if (runtime !== null && runtime !== 'recording') {
            throw new Error(`runtime recording state is '${runtime}', expected 'recording'`);
        }
        await logBenchmarkPhase(page, `PROOF_RUNTIME_RECORDING_STARTED_${label.toUpperCase()}`);
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-recording-not-started`);
        throw new Error(`Benchmark recording precondition failed for ${label}\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * Stop via the rendered `during` control and prove the recorder is GONE.
 *
 * Deliberately does NOT assert an attribute on the stopped control: the element is unmounted, and
 * `toHaveAttribute('data-recording', 'false')` on an unmounted element is an assertion about something
 * that does not exist. That was the third stale assertion in this journey.
 */
/**
 * #1304 Task 2 — START a benchmark recording through the CURRENT control.
 *
 * The three authoritative benchmark specs clicked `session-start-stop-button`, a combined toggle the
 * product retired in the session overhaul. `MicCard` renders a status-dependent control and
 * `RecorderBar` REPLACES it while recording — it does not toggle it — so the old selector could not
 * resolve at all. Resolving the control from `MIC_CONTROL_BY_STATUS` keeps the harness and the product
 * on one definition rather than a hand-copied id.
 *
 * A known loading state gets its own bounded readiness wait. Once actionable, an absent control is
 * a harness/product mismatch and uses the separate short control budget.
 */
export async function startBenchmarkRecording(page: Page, label: string, modelReadinessTimeoutMs = 30_000, opts: StartActivationOptions = {}): Promise<void> {
    if (!Number.isFinite(modelReadinessTimeoutMs) || modelReadinessTimeoutMs <= 0) {
        throw new Error('INVALID_SETUP model readiness budget must be finite and positive');
    }
    // #1416 — THE TAKE MAY ALREADY BE RUNNING, BECAUSE SETUP STARTED IT.
    //
    // `preparePrivateModelIfPrompted` presses the cold control, and since #1415/#1416 that single
    // activation consents, downloads AND records. So on a first-run account the take is already
    // running by the time this is called, `RecorderBar` has replaced `MicCard`, and the start control
    // this resolves from `data-model-status` no longer exists.
    //
    // Pressing anything here would be the worse outcome: a SECOND session row, which corrupts exactly
    // the count the three-session retention proof exists to measure. Every caller of this helper is
    // covered by this one check, so no spec has to remember the rule.
    if ((await page.getByTestId(RECORDER_STOP).count()) > 0) {
        await logBenchmarkPhase(page, `${label.toUpperCase()}_TAKE_ALREADY_RUNNING_FROM_SETUP`);
        return;
    }
    // J5.b (#2276): the control follows the status the mic card PRESENTS, which is availability-aware. <html> keeps the
    // published value: `idle` there can be a card still `checking`, the cold control after a missing-model answer, or
    // the conditional cold control once the availability check ended unanswered. Read <html> only with no card mounted.
    const readPresentedStatus = () => page.evaluate(() =>
        document.querySelector('[data-testid="mic-card"]')?.getAttribute('data-model-status')
        ?? document.documentElement.getAttribute('data-model-status'));
    let status = await readPresentedStatus();
    if (status === 'loading' || status === 'checking') {
        // #1593 case2: loading deliberately disables Start. A product switch may still be warming the model, so one
        // snapshot cannot prove a missing control. Bound this wait; never press Retry/Download to hide its terminal.
        // J5.b: `checking` (availability not answered yet) holds the control the same way and gets the same bounded wait.
        const waitedOn = status;
        const budget = Math.min(modelReadinessTimeoutMs, 30_000);
        await logBenchmarkPhase(page, `${label.toUpperCase()}_MODEL_READINESS_WAIT_START`);
        try {
            // From `checking` a warm device usually passes through `loading` (model init) on its way to `ready`.
            const held = waitedOn === 'checking' ? ['checking', 'loading'] : ['loading'];
            await page.waitForFunction(({ stopId, heldStates }) => {
                if (document.querySelector(`[data-testid="${stopId}"]`) !== null) return true;
                const presented = document.querySelector('[data-testid="mic-card"]')?.getAttribute('data-model-status')
                    ?? document.documentElement.getAttribute('data-model-status');
                return !heldStates.includes(presented ?? '');
            }, { stopId: RECORDER_STOP, heldStates: held }, { timeout: budget });
        } catch (error) {
            const timeout = error !== null && typeof error === 'object' && 'name' in error && error.name === 'TimeoutError';
            const reason = timeout ? 'MODEL_READINESS_TIMEOUT' : 'MODEL_READINESS_OBSERVATION_FAILED';
            const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-${reason.toLowerCase()}`);
            throw new Error(`Benchmark start precondition failed for ${label}: ${reason} after at most ${budget}ms\n${JSON.stringify(snapshot, null, 2)}`);
        }
        if ((await page.getByTestId(RECORDER_STOP).count()) > 0) {
            await logBenchmarkPhase(page, `${label.toUpperCase()}_TAKE_ALREADY_RUNNING_DURING_MODEL_WAIT`);
            return;
        }
        status = await readPresentedStatus();
        // From `loading` only `ready` is a start. From `checking`, a start is Start or Download & start (the cold or the
        // conditional cold control); a setup failure is a terminal to report, never a Retry pressed to hide it.
        const startControls: ReadonlyArray<string | null> = [MIC_CONTROL_BY_STATUS.ready, MIC_CONTROL_BY_STATUS['download-required']];
        if (waitedOn === 'loading' ? status !== 'ready' : (status === 'init-failed' || status === 'error' || !startControls.includes(micControlFor(status)))) {
            const reason = status === null ? 'MODEL_READINESS_OBSERVATION_FAILED' : 'MODEL_READINESS_FAILED';
            const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-model-not-ready`);
            throw new Error(`Benchmark start precondition failed for ${label}: ${reason} terminal status '${String(status)}'\n${JSON.stringify(snapshot, null, 2)}`);
        }
        await logBenchmarkPhase(page, `${label.toUpperCase()}_MODEL_READINESS_READY`);
    }
    const control = micControlFor(status);
    if (control === null) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-no-actionable-control`);
        throw new Error(`Benchmark start precondition failed for ${label}: model status '${String(status)}' has no actionable control\n${JSON.stringify(snapshot, null, 2)}`);
    }
    try {
        // Readiness can expose a briefly disabled Start while an earlier held intent resumes. Wait for EITHER the
        // actual enabled button or its running take. Return the button from that same observation: a later locator
        // lookup can wait for, and accidentally acquire, a replacement belonging to a different take.
        const controlDeadline = Date.now() + MISSING_CONTROL_TIMEOUT_MS;
        const observed = await page.waitForFunction(({ controlId, stopId }) => {
            if (document.querySelector(`[data-testid="${stopId}"]`)) return true;
            const buttons = document.querySelectorAll<HTMLButtonElement>(`[data-testid="${controlId}"]`);
            if (buttons.length > 1) throw new Error(`START_CONTROL_NOT_UNIQUE count=${buttons.length}`);
            const button = buttons.item(0);
            return button !== null && button.disabled === false ? button : false;
        }, { controlId: control, stopId: RECORDER_STOP }, { timeout: MISSING_CONTROL_TIMEOUT_MS });
        try {
            const target = observed.asElement();
            if (!target) {
                await logBenchmarkPhase(page, `${label.toUpperCase()}_TAKE_ALREADY_RUNNING_BEFORE_START`);
                return;
            }
            // RWT's wrapper delays Locator/Keyboard actions, not ElementHandle actions. Preserve the exact configured
            // reflex explicitly while retaining this node's identity through that delay; never re-resolve a locator.
            const reflexMs = activeHumanReflexMs();
            if (reflexMs > 0) await new Promise((resolve) => setTimeout(resolve, reflexMs));
            if ((await page.getByTestId(RECORDER_STOP).count()) > 0) return;
            const identity = await target.evaluate((element) => ({ connected: element.isConnected,
                control: element.getAttribute('data-testid') }));
            if (!identity.connected) throw new Error('the original start control was detached');
            if (identity.control !== control) throw new Error('the observed start control changed identity before activation');
            // Native click may wait for actionability. Keep an event-time guard so that this same DOM button cannot
            // become Retry/Download during that wait and receive the old Start intent. Invalid attempts are blocked
            // before product click handlers and reported as failures; the guard never substitutes a synthetic click.
            const activation = await target.evaluateHandle((element, expected) => {
                if (!(element instanceof HTMLButtonElement)) throw new Error('the observed mic control is not a button');
                const state = { accepted: false, rejected: false, cleanup: (): void => undefined };
                const changed = (records: MutationRecord[]) => {
                    if (records.some((record) => record.attributeName === 'disabled'
                        ? record.oldValue !== null || element.disabled
                        : record.oldValue !== expected || element.getAttribute('data-testid') !== expected)) state.rejected = true;
                };
                const observer = new MutationObserver(changed);
                const guard = (event: Event) => {
                    changed(observer.takeRecords());
                    if (state.rejected || !element.isConnected || element.disabled
                        || element.getAttribute('data-testid') !== expected
                        || document.querySelectorAll(`[data-testid="${expected}"]`).length !== 1
                        || !(event.target instanceof Node) || !element.contains(event.target)) {
                        state.rejected = true;
                        event.preventDefault();
                        event.stopImmediatePropagation();
                        return;
                    }
                    state.accepted = true;
                    state.cleanup();
                };
                state.cleanup = () => { observer.disconnect(); document.removeEventListener('click', guard, true); };
                observer.observe(element, { attributes: true, attributeOldValue: true, attributeFilter: ['data-testid', 'disabled'] });
                document.addEventListener('click', guard, true);
                return state;
            }, control);
            try {
                // #1835: the readback is the last thing before the click — after the control wait, the reflex pause, the
                // identity check and the event-time guard. A refusal clicks nothing; the finally below still removes the guard.
                // The readback's own latency (a server read) never counts against the control budget: a slow but successful read
                // must not turn an enabled Start into a start-precondition failure (Codex on ab89d68).
                const readbackStartedAt = Date.now();
                await runBeforeClick(opts.beforeClick);
                const remaining = controlDeadline + (Date.now() - readbackStartedAt) - Date.now();
                if (remaining <= 0) throw new Error('the Start control budget expired before activation');
                await target.click({ timeout: remaining });
                const result = await activation.evaluate((state) => ({ accepted: state.accepted, rejected: state.rejected }));
                if (!result.accepted || result.rejected) throw new Error('the Start identity changed or was lost during activation');
            } finally {
                await activation.evaluate((state) => state.cleanup()).catch(() => undefined);
                await activation.dispose().catch(() => undefined);
            }
        } finally {
            await observed.dispose().catch(() => undefined);
        }
    } catch (error) {
        if (error instanceof BeforeClickRefusal) throw error.original;
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-recording-not-started`);
        throw new Error(`Benchmark start precondition failed for ${label}\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * #1304 Task 2 — read the CURRENT rendered transcript surface, FAILING CLOSED.
 *
 * The retired `transcript-container` renders nowhere, so `textContent()` resolved to null and the
 * callers' `normalizeText(null)` turned it into `''` — an empty transcript indistinguishable from a
 * model that produced nothing. That is the vacuous-check pattern applied to every browser-path
 * measurement.
 *
 * Absent or unreadable evidence now returns a NAMED invalid reason instead of empty text, so the
 * caller emits no WER row rather than a confident zero.
 */
export type BenchmarkTranscriptRead =
    | { ok: true; text: string }
    | { ok: false; invalidReason: 'transcript_surface_absent' | 'transcript_surface_empty' };

export async function readBenchmarkTranscript(page: Page): Promise<BenchmarkTranscriptRead> {
    // BOTH current surfaces are consulted before any verdict. Returning `empty` as soon as
    // `transcript-content` existed-but-was-blank reported "no speech" while `live-transcript` was
    // carrying healthy INTERIM text — the committed surface is legitimately empty mid-recording, so
    // stopping at it recreated the very false-negative this helper exists to remove.
    let anySurfacePresent = false;
    for (const testId of [TRANSCRIPT_CONTENT, LIVE_TRANSCRIPT]) {
        const locator = page.getByTestId(testId);
        if (await locator.count() === 0) continue;
        anySurfacePresent = true;
        const raw = await locator.first().textContent();
        const text = (raw ?? '').replace(/\s+/g, ' ').trim();
        if (text.length > 0) return { ok: true, text };
    }
    return anySurfacePresent
        ? { ok: false, invalidReason: 'transcript_surface_empty' }
        : { ok: false, invalidReason: 'transcript_surface_absent' };
}

/**
 * `onClicked` (#1258, Codex P2 r4278702635 / PM 6192426838): called synchronously the moment the Stop CLICK resolves, before
 * the recorder-bar and phase-log postconditions — so a caller can tell a failed click from a failure after it. Optional;
 * every existing caller is unchanged, and postcondition or logging failures still throw exactly as before.
 */
export async function stopBenchmarkRecording(page: Page, label: string, timeout = 120_000, onClicked?: () => void) {
    const stop = page.getByTestId(RECORDER_STOP);
    try {
        await expect(stop, `${label}: stop control`).toBeEnabled({ timeout: MISSING_CONTROL_TIMEOUT_MS });
        await stop.click();
        onClicked?.();
        await expect(page.getByTestId(RECORDER_BAR), `${label}: the recorder bar must disappear on stop`)
            .toHaveCount(0, { timeout });
        await logBenchmarkPhase(page, `PROOF_RUNTIME_RECORDING_STOPPED_${label.toUpperCase()}`);
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-recording-not-stopped`);
        throw new Error(`Benchmark stop precondition failed for ${label}\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * #1897 (Sam, f2bb1ae HOLD): the part of `stopBenchmarkRecording` that runs AFTER the click, for a Stop that was clicked by
 * the take monitor's own atomic check-and-click (`guardedStopClick`) rather than by a separate Playwright click. Same
 * postconditions and the same failure snapshot as `stopBenchmarkRecording`.
 */
export async function confirmBenchmarkStopped(page: Page, label: string, timeout = 120_000) {
    try {
        await expect(page.getByTestId(RECORDER_BAR), `${label}: the recorder bar must disappear on stop`)
            .toHaveCount(0, { timeout });
        await logBenchmarkPhase(page, `PROOF_RUNTIME_RECORDING_STOPPED_${label.toUpperCase()}`);
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-recording-not-stopped`);
        throw new Error(`Benchmark stop precondition failed for ${label}\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * ATOMIC, PRIVACY-SAFE diagnostics for the live transcript surface.
 *
 * Attempt 6 read `transcript-container.textContent` as empty while the page visibly showed 122 words
 * of draft text. Nothing in the snapshot could explain that, because the probe reported only the
 * single string it managed to read — and reported an unreadable surface identically to an empty one.
 *
 * So this records SHAPES, never content: element counts, connectedness, child counts and text
 * LENGTHS. No transcript text is captured, so the diagnostics are safe to attach to a public run.
 * Everything is read inside ONE evaluate, so every field describes the same instant rather than a
 * smear across several round-trips.
 *
 * Read errors PROPAGATE. A surface that cannot be read must fail closed; reporting zeros for it is
 * the silent-empty class that made the original defect invisible.
 */
export interface TranscriptSurfaceDiagnostics {
    counts: Record<string, number>;
    /** Present-but-zero for every RETIRED id, so a regression to them is obvious rather than alarming. */
    retiredCounts: Record<string, number>;
    shell: { found: boolean; sessionState: string | null };
    card: { found: boolean; liveIndicator: boolean; finalizingBanner: boolean };
    headerMeta: { found: boolean; words: number | null; textLength: number | null };
    liveTranscript: {
        found: boolean;
        isConnected: boolean | null;
        childElementCount: number | null;
        textContentLength: number | null;
        innerTextLength: number | null;
        interimLength: number | null;
        wordLikeCount: number | null;
        caretPresent: boolean;
    };
    content: { found: boolean; textContentLength: number | null };
    runtime: { transcriptLength: number | null; selectedForSaveLength: number | null; hasSaveCandidate: boolean };
}

export async function captureTranscriptSurfaceDiagnostics(page: Page): Promise<TranscriptSurfaceDiagnostics> {
    return page.evaluate((ids) => {
        const one = (tid: string) => document.querySelector(`[data-testid="${tid}"]`) as HTMLElement | null;
        const count = (tid: string) => document.querySelectorAll(`[data-testid="${tid}"]`).length;
        const textLen = (tid: string) => { const e = one(tid); return e ? (e.textContent ?? '').trim().length : null; };
        const shell = one(ids.shell);
        const live = one(ids.liveTranscript);
        const meta = one(ids.headerMeta);
        const metaText = meta ? (meta.textContent ?? '').trim() : null;
        const wordsMatch = /(\d+)\s+words/.exec(metaText ?? '');
        const dbg = (window as Window & { __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown> })
            .__SPEECH_RUNTIME_DEBUG__?.() ?? {};
        return {
            counts: Object.fromEntries(ids.landmarks.map((t: string) => [t, count(t)])),
            retiredCounts: Object.fromEntries(ids.retired.map((t: string) => [t, count(t)])),
            shell: { found: !!shell, sessionState: shell ? shell.getAttribute(ids.stateAttr) : null },
            card: {
                found: !!one(ids.card),
                liveIndicator: !!one(ids.liveIndicator),
                finalizingBanner: !!one(ids.finalizingBanner),
            },
            headerMeta: {
                found: !!meta,
                words: wordsMatch ? Number(wordsMatch[1]) : null,
                textLength: metaText === null ? null : metaText.length,
            },
            liveTranscript: {
                found: !!live,
                isConnected: live ? live.isConnected : null,
                childElementCount: live ? live.childElementCount : null,
                textContentLength: live ? (live.textContent ?? '').trim().length : null,
                innerTextLength: live
                    ? (typeof live.innerText === 'string' ? live.innerText.trim().length : null)
                    : null,
                interimLength: textLen(ids.interim),
                // Word-like tokens, so static punctuation/chrome cannot pass as recognized speech.
                wordLikeCount: live
                    ? ((live.textContent ?? '').trim().match(/[A-Za-z0-9']+/g) ?? []).length
                    : null,
                // The caret is an EMPTY styled span; it contributes no characters and must never be
                // what satisfies a text check.
                caretPresent: !!one(ids.caret),
            },
            content: { found: !!one(ids.content), textContentLength: textLen(ids.content) },
            runtime: {
                transcriptLength: typeof dbg.transcriptLength === 'number' ? dbg.transcriptLength : null,
                selectedForSaveLength: typeof dbg.selectedTranscriptForSaveLength === 'number'
                    ? dbg.selectedTranscriptForSaveLength : null,
                hasSaveCandidate: !!dbg.saveCandidate,
            },
        };
    }, {
        shell: SESSION_SHELL, stateAttr: SESSION_STATE_ATTR, card: TRANSCRIPT_CARD,
        liveIndicator: TRANSCRIPT_LIVE_INDICATOR, finalizingBanner: TRANSCRIPT_FINALIZING_BANNER,
        headerMeta: TRANSCRIPT_HEADER_META, content: TRANSCRIPT_CONTENT, liveTranscript: LIVE_TRANSCRIPT,
        interim: LIVE_INTERIM, caret: LIVE_CARET,
        landmarks: [...DURING_STATE_LANDMARKS, TRANSCRIPT_HEADER_META, LIVE_INTERIM],
        retired: [...RETIRED_TRANSCRIPT_IDS],
    });
}

/**
 * DURING RECORDING — require the real during-state surface AND positive recognized text.
 *
 * Two independent signals, both required, because either alone can lie:
 *   - the numeric word count parsed from `transcript-header-meta` (the product's own tally); and
 *   - positive text length inside `live-transcript`.
 * Static chrome and the zero-width caret cannot satisfy the second, and a stale tally cannot satisfy
 * the first on its own.
 *
 * Landmarks are checked FIRST and reported by name, so "the surface is not the one we think" can never
 * again be mistaken for "the product produced nothing" — which is exactly how attempt 7 was misread.
 */
export async function expectBenchmarkDraftActivity(page: Page, label: string, timeout = 60_000, minWords = 1) {
    try {
        await expect(async () => {
            const d = await captureTranscriptSurfaceDiagnostics(page);
            const missing = Object.entries(d.counts)
                .filter(([tid, n]) => (DURING_STATE_LANDMARKS as readonly string[]).includes(tid) && n === 0)
                .map(([tid]) => tid);
            expect(missing, `during-state landmarks missing: ${missing.join(', ') || 'none'}`).toEqual([]);
            expect(d.shell.sessionState, 'session shell must report the during state').toBe('during');
            // HEADER COUNT IS DIAGNOSTIC ONLY DURING RECORDING. Production derives it from
            // `wordCount(transcriptContent)` — the COMMITTED text — while `live-transcript` renders
            // committed PLUS interim tokens. So a healthy interim-only state legitimately shows
            // "0 words" beside visible recognized text. Requiring the header to be positive here would
            // reject that state and reintroduce exactly the attempt-6 defect: demanding committed
            // output mid-recording. The authoritative post-Stop check remains the save candidate.
            expect(
                d.liveTranscript.wordLikeCount,
                `live-transcript has no recognized words (words=${String(d.liveTranscript.wordLikeCount)} `
                + `len=${String(d.liveTranscript.textContentLength)} interim=${String(d.liveTranscript.interimLength)} `
                + `headerMetaDiagnosticOnly=${String(d.headerMeta.words)} caret=${d.liveTranscript.caretPresent})`,
            ).toBeGreaterThanOrEqual(minWords);
        }).toPass({ timeout, intervals: [500, 1_000, 2_000] });
        await logBenchmarkPhase(page, `PROOF_TIMING_FIRST_DRAFT_${label.toUpperCase()}`);
    } catch (error) {
        const diagnostics = await captureTranscriptSurfaceDiagnostics(page);
        const snapshot = (await collectBenchmarkPreconditionSnapshot(page, `${label}-draft-activity-missing`));
        throw new Error(
            `Draft-activity precondition failed for ${label}\n`
            + `TRANSCRIPT_SURFACE_DIAGNOSTICS ${JSON.stringify(diagnostics)}\n`
            + `${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`
        );
    }
}

/**
 * AFTER STOP — require the FINALIZED, selected-for-save transcript to carry real words.
 *
 * This is the assertion that actually protects the retention contract: what gets persisted is the
 * save candidate, so that is what must be non-trivial. Word counts come from the candidate itself
 * rather than from scraped DOM, so display formatting can never inflate or deflate the verdict, and
 * no transcript content is read.
 */
export async function expectFinalizedTranscriptOutput(
    page: Page, label: string, candidate: BenchmarkSaveCandidate, minWords = 3,
) {
    // A NUMERIC WORD COUNT IS REQUIRED. Length is diagnostic only and can never substitute: a
    // length-only candidate was previously described as acceptable while `(words ?? 0) <= minWords`
    // rejected it anyway, so the stated contract and the code disagreed. Requiring the count outright
    // removes the ambiguity — characters cannot distinguish real speech from a single long token.
    const rawWords = candidate.meaningfulWordCount ?? candidate.finalWordCount;
    const words = typeof rawWords === 'number' && Number.isFinite(rawWords) ? rawWords : null;
    const chars = candidate.selectedForSaveLength ?? null;
    if (words === null) {
        const diagnostics = await captureTranscriptSurfaceDiagnostics(page);
        throw new Error(
            `Finalized-transcript precondition failed for ${label}: the save candidate exposes NO numeric `
            + `word count (meaningfulWordCount/finalWordCount), so "finalized output" is unverifiable — `
            + `failing closed. selectedForSaveLength=${String(chars)} is diagnostic only and cannot stand in.\n`
            + `TRANSCRIPT_SURFACE_DIAGNOSTICS ${JSON.stringify(diagnostics)}`
        );
    }
    if (words <= minWords) {
        const diagnostics = await captureTranscriptSurfaceDiagnostics(page);
        const snapshot = (await collectBenchmarkPreconditionSnapshot(page, `${label}-finalized-transcript-missing`));
        throw new Error(
            `Finalized-transcript precondition failed for ${label}: selected-for-save transcript has `
            + `${String(words)} meaningful words (need > ${minWords}), length ${String(chars)}\n`
            + `TRANSCRIPT_SURFACE_DIAGNOSTICS ${JSON.stringify(diagnostics)}\n${JSON.stringify(snapshot, null, 2)}`
        );
    }
    await logBenchmarkPhase(page, `PROOF_JOURNEY_FINALIZED_TRANSCRIPT_${label.toUpperCase()}`);
}

/**
 * @deprecated for the #1306 journey — asserts COMMITTED output, which is empty by design while
 * recording. Retained for the six separately-owned benchmark specs that still call it; they need
 * their own phase-contract review (see #1306 attempt 6).
 */
export async function expectBenchmarkTranscriptOutput(page: Page, label: string, timeout = 20_000, minWords = 5) {
    try {
        await expect(async () => {
            // Reads whichever surface the calling spec's page actually renders. `transcript-container`
            // is dead in production; `live-transcript` is current. Both are tried so the six
            // separately-owned specs still calling this keep working while they are migrated.
            const text = await page.getByTestId('live-transcript').or(page.getByTestId('transcript-container'))
                .first().textContent().catch(() => '') ?? '';
            const currentWordCount = text.trim().split(/\s+/).filter(w => w.length > 2).length;
            expect(currentWordCount).toBeGreaterThan(minWords);
        }).toPass({ timeout });
        await logBenchmarkPhase(page, `PROOF_TIMING_FIRST_TEXT_${label.toUpperCase()}`);
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-transcript-output-missing`);
        throw new Error(`Benchmark transcript precondition failed for ${label}: transcript did not exceed ${minWords} words before WER\n${JSON.stringify(snapshot, null, 2)}\n${error instanceof Error ? error.message : String(error)}`);
    }
}

type BenchmarkSaveCandidate = {
    selectedForSave?: string;
    saveCandidateReason?: string;
    selectedForSaveLength?: number;
    finalWordCount?: number;
    meaningfulWordCount?: number;
    resultTranscriptLength?: number;
    chunkTranscriptLength?: number;
    storeTranscriptLength?: number;
    storePartialTranscriptLength?: number;
    visibleStoreTranscriptLength?: number;
    frozenStopTranscriptLength?: number;
    candidateLengths?: Array<{ source: string; length: number }>;
    repetitionRisk?: boolean;
    repetitionRiskReason?: 'adjacent_loop' | 'near_whole_doubling' | 'repeated_span' | null;
    repeatedSpanSummary?: string | null;
};

export async function attachPrivateBenchmarkEvidence(
    page: Page,
    testInfo: TestInfo,
    label: string,
): Promise<void> {
    const includeAudioDataUrl = process.env.STT_INCLUDE_AUDIO_DATA_URL === 'true';
    const evidence = await page.evaluate(({ evidenceLabel, includeAudioDataUrl: shouldIncludeAudioDataUrl }) => {
        const root = document.documentElement;
        const debugWindow = window as Window & {
            __SPEECH_RUNTIME_DEBUG__?: () => Record<string, unknown>;
            __PRIVATE_STT_TIMELINE__?: unknown[];
            __PRIVATE_TRANSCRIPT_TRACE__?: unknown[];
            __PRIVATE_INFERENCE_AUDIO_CHUNKS__?: Array<Record<string, unknown> & { wavDataUrl?: string }>;
            __PRIVATE_UTTERANCE_AUDIO_CHUNKS__?: Array<Record<string, unknown> & { wavDataUrl?: string }>;
        };
        // Same correction as the snapshot probe: read the surface the product renders.
        const transcriptContainer = document.querySelector('[data-testid="live-transcript"]')
            ?? document.querySelector('[data-testid="transcript-content"]');
        const mapAudioChunk = (chunk: Record<string, unknown> & { wavDataUrl?: string }) => {
            const { wavDataUrl, ...rest } = chunk;
            return {
                ...rest,
                wavDataUrlBytes: typeof wavDataUrl === 'string' ? wavDataUrl.length : 0,
                ...(shouldIncludeAudioDataUrl ? { wavDataUrl: wavDataUrl ?? null } : {}),
            };
        };

        return {
            label: evidenceLabel,
            capturedAt: new Date().toISOString(),
            url: window.location.href,
            root: {
                appReady: root.getAttribute('data-app-ready'),
                runtimeState: root.getAttribute('data-runtime-state'),
                sttReady: root.getAttribute('data-stt-ready'),
                modelStatus: root.getAttribute('data-model-status'),
                sessionPersisted: root.getAttribute('data-session-persisted'),
                transcriptState: transcriptContainer?.getAttribute('data-transcript-state') ?? null,
            },
            // Counts only. This is written to an ATTACHED artifact; recognized speech must not be in it.
            // A benchmark that genuinely needs hypothesis text for scoring must use a separate,
            // explicitly controlled scoring path — not this production-proof diagnostic.
            transcriptChars: transcriptContainer?.textContent?.replace(/\s+/g, ' ').trim().length ?? null,
            transcriptWords: (() => {
                const t = transcriptContainer?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
                return transcriptContainer ? (t ? t.split(/\s+/).filter(Boolean).length : 0) : null;
            })(),
            runtime: typeof debugWindow.__SPEECH_RUNTIME_DEBUG__ === 'function'
                ? debugWindow.__SPEECH_RUNTIME_DEBUG__()
                : null,
            privateTimeline: debugWindow.__PRIVATE_STT_TIMELINE__ ?? [],
            privateTranscriptTrace: debugWindow.__PRIVATE_TRANSCRIPT_TRACE__ ?? [],
            privateAudioChunks: (debugWindow.__PRIVATE_INFERENCE_AUDIO_CHUNKS__ ?? []).map(mapAudioChunk),
            privateUtteranceAudioChunks: (debugWindow.__PRIVATE_UTTERANCE_AUDIO_CHUNKS__ ?? []).map(mapAudioChunk),
        };
    }, { evidenceLabel: label, includeAudioDataUrl }).catch((error) => ({
        label,
        capturedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
        url: page.url(),
    }));

    const evidenceJson = JSON.stringify(evidence, null, 2);
    const evidencePath = testInfo.outputPath(`${label}-private-benchmark-evidence.json`);
    fs.writeFileSync(evidencePath, evidenceJson);

    await testInfo.attach(`${label}-private-benchmark-evidence.json`, {
        path: evidencePath,
        contentType: 'application/json',
    });
}

/**
 * B1 — Browser WASM Private-mode smoke caveat. Stamped on every runtime-identity artifact so the
 * evidence can never be mistaken for the WebGPU real-device proof (Option A).
 */
export const PRIVATE_WASM_SMOKE_CAVEAT =
    'CI WASM fallback only; not a WebGPU real-device proof. Proves the browser WASM Private path ' +
    '(model fetch + init + transcript), NOT WebGPU on real hardware, microphone capture, or no-audio-egress.';

export type PrivateRuntimeIdentity = Record<string, unknown> | null;

/**
 * B1 — capture the consolidated Private STT runtime identity (window.__STT_IDENTITY__(): model id,
 * source, approx size, resolved device/backend, fallback) into a NAMED evidence artifact with the
 * explicit WASM-not-WebGPU caveat, and return it so the caller can assert the pinned WASM run did
 * not silently engage WebGPU. Additive and self-guarding — never throws on its own.
 */
export async function attachPrivateRuntimeIdentityEvidence(
    page: Page,
    testInfo: TestInfo,
    ctx: {
        label: string;
        expectedDevice: 'wasm' | 'webgpu';
        expectedModelId?: string;
        transcript?: string;
        wer?: number;
        accuracyPct?: number;
    },
): Promise<PrivateRuntimeIdentity> {
    const identity = await page.evaluate(() => {
        const win = window as Window & { __STT_IDENTITY__?: () => Record<string, unknown> };
        try {
            return typeof win.__STT_IDENTITY__ === 'function' ? win.__STT_IDENTITY__() : null;
        } catch {
            return null;
        }
    }).catch(() => null);

    const evidence = {
        label: ctx.label,
        capturedAt: new Date().toISOString(),
        caveat: PRIVATE_WASM_SMOKE_CAVEAT,
        expectedDevice: ctx.expectedDevice,
        expectedModelId: ctx.expectedModelId ?? null,
        identity,
        transcript: ctx.transcript ?? null,
        wer: typeof ctx.wer === 'number' ? Number(ctx.wer.toFixed(4)) : null,
        accuracyPct: ctx.accuracyPct ?? null,
    };

    const evidencePath = testInfo.outputPath(`${ctx.label}-runtime-identity.json`);
    fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await testInfo.attach(`${ctx.label}-runtime-identity.json`, {
        path: evidencePath,
        contentType: 'application/json',
    });
    console.log(`[${ctx.label}] runtime identity: ${JSON.stringify(identity)}`);
    console.log(`[${ctx.label}] CAVEAT: ${PRIVATE_WASM_SMOKE_CAVEAT}`);
    // The app declares `window.__STT_IDENTITY__` as returning the `SttIdentity` INTERFACE, and
    // TypeScript gives interfaces no implicit index signature — so it is not assignable to
    // `Record<string, unknown>` even though it IS a string-keyed object at runtime. Importing the
    // interface here would pull another program's globals into the live typecheck, so the bridge is
    // confined to this one boundary. Callers read named fields; the value is otherwise JSON-serialised.
    return identity as PrivateRuntimeIdentity;
}

export async function waitForBenchmarkSaveCandidate(
    page: Page,
    label: string,
    timeout = 90_000,
): Promise<BenchmarkSaveCandidate> {
    try {
        await expect(async () => {
            const candidate = await page.evaluate(() => {
                const debugWindow = window as Window & {
                    __SPEECH_RUNTIME_DEBUG__?: () => { saveCandidate?: BenchmarkSaveCandidate | null };
                };
                return debugWindow.__SPEECH_RUNTIME_DEBUG__?.().saveCandidate ?? null;
            });
            expect(candidate, 'saveCandidate must be exposed after Stop').toBeTruthy();
        }).toPass({ timeout, intervals: [250, 500, 1_000, 2_000] });

        const candidate = await page.evaluate(() => {
            const debugWindow = window as Window & {
                __SPEECH_RUNTIME_DEBUG__?: () => { saveCandidate?: BenchmarkSaveCandidate | null };
            };
            return debugWindow.__SPEECH_RUNTIME_DEBUG__?.().saveCandidate ?? null;
        });
        await logBenchmarkPhase(page, `PROOF_JOURNEY_SAVE_CANDIDATE_READY_${label.toUpperCase()}`);
        if (!candidate) {
            throw new Error('saveCandidate unexpectedly missing after wait.');
        }
        return candidate;
    } catch (error) {
        const snapshot = await collectBenchmarkPreconditionSnapshot(page, `${label}-save-candidate-missing`);
        throw new Error(
            `PROOF_FAIL proof.journey.stop_save_detail saveCandidate missing for ${label} after ${timeout}ms\n` +
            `${JSON.stringify(snapshot, null, 2)}\n` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
    }
}
