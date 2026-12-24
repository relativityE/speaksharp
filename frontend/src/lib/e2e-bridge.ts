// src/lib/e2e-bridge.ts
/**
 * ============================================================================
 * E2E TEST INFRASTRUCTURE MODULE
 * ============================================================================
 * 
 * PURPOSE:
 * --------
 * Provides test infrastructure for End-to-End testing with Playwright.
 * ONLY loaded when ENV.isTest === true (production code stays clean).
 * 
 * CONTENTS:
 * ---------
 * 1. initializeE2EEnvironment() - Sets up test environment (mswReady, mocks)
 * 2. dispatchE2EEvent() - Sends custom events for test synchronization
 * 3. getInitialSession() - Returns mock session when __E2E_MOCK_SESSION__ set
 * 4. dispatchMockTranscript() - Simulates speech recognition output
 * 5. MockPrivateWhisper - FAKE Whisper service for fast E2E tests
 *    - Simulates 600ms model load (vs real 2-5 seconds)
 *    - Used when __E2E_MOCK_LOCAL_WHISPER__ flag is set
 * 
 * RELATED FILES:
 * --------------
 * - tests/e2e/private-stt.e2e.spec.ts - Uses MockPrivateWhisper
 * - frontend/src/services/transcription/TranscriptionService.ts - Checks for mock
 * - frontend/src/main.tsx - Calls initializeE2EEnvironment()
 * 
 * USAGE IN TESTS:
 * ---------------
 * To use MockPrivateWhisper in E2E tests:
 *   await page.evaluate(() => { (window as any).__E2E_MOCK_LOCAL_WHISPER__ = true; });
 * 
 * @see docs/ARCHITECTURE.md - "Private STT (Whisper) & Service Worker Caching"
 */

import { Session } from '@supabase/supabase-js';
import logger from '../lib/logger';
import { redactTranscript } from '../lib/logRedaction';
import { MOCK_SESSION } from '@shared/test-fixtures';
import { TranscriptionModeOptions, Transcript } from '@/services/transcription/modes/types';
import { ENV } from '@/config/TestFlags';
import { getE2EConfig } from '../../../tests/types/e2eConfig';
import { useReadinessStore } from '@/stores/useReadinessStore';

/**
 * E2E Window interface - extends Window with all E2E-specific properties.
 * This ensures type safety across the bridge boundary.
 */
interface E2EWindow extends Window {
    __E2E_CONTEXT__?: boolean;
    __E2E_MOCK_SESSION__?: boolean;
    __activeSpeechRecognition?: MockSpeechRecognition;
    SpeechRecognition?: typeof MockSpeechRecognition;
    webkitSpeechRecognition?: typeof MockSpeechRecognition;
    MockPrivateWhisper?: typeof MockPrivateWhisper;
    dispatchMockTranscript?: (transcript: string, isFinal?: boolean) => void;
    mswReady?: boolean;
    __e2eBridgeReady__?: boolean;
    __e2eProfileLoaded__?: boolean;
    __E2E_EMPTY_SESSIONS__?: boolean;
    __E2E_ADVANCE_PROGRESS__?: (progress: number) => void;
}

export function shouldSkipMSW({
    isPlaywright,
    skipMSWEnv,
    useLiveDBEnv,
}: {
    isPlaywright: boolean;
    skipMSWEnv?: string | boolean;
    useLiveDBEnv?: string | boolean;
}): boolean {
    return Boolean(isPlaywright)
        || skipMSWEnv === true
        || skipMSWEnv === 'true'
        || useLiveDBEnv === true
        || useLiveDBEnv === 'true';
}

/** Type for speech recognition result with isFinal flag */
interface MockSpeechResult extends Array<{ transcript: string; confidence: number }> {
    isFinal?: boolean;
}

/**
 * Initializes the E2E test environment
 * - Starts MSW for network request mocking
 * - Sets window.mswReady flag for test synchronization
 */
export const initializeE2EEnvironment = async (): Promise<void> => {
    try {
        logger.info('[E2E Bridge] Initializing E2E environment');

        // Skip MSW when Playwright route mocks or live backend flags own the network layer.
        // This prevents the generated service worker passthrough path from handling
        // navigation/API requests in live/manual preview runs.
        const e2eWin = window as unknown as E2EWindow;
        const isPlaywright = Boolean(e2eWin.__E2E_CONTEXT__);
        const skipMSW = shouldSkipMSW({
            isPlaywright,
            skipMSWEnv: import.meta.env.VITE_SKIP_MSW,
            useLiveDBEnv: import.meta.env.VITE_USE_LIVE_DB,
        });

        if (!skipMSW) {
            logger.info('[E2E Bridge] Starting MSW worker for manual preview...');
            const { worker } = await import('../mocks/browser');
            await worker.start({
                onUnhandledRequest: 'bypass',
            });
            logger.info('[E2E Bridge] MSW worker started successfully');
        } else {
            logger.info({ isPlaywright }, '[E2E Bridge] MSW worker skipped');
        }

        const e2eConfig = getE2EConfig();
        if (e2eConfig.stt.mode === 'mock') {
            setupSpeechRecognitionMock();
        } else {
            logger.info('[E2E Bridge] Preserving real SpeechRecognition for live STT mode');
        }

        window.mswReady = true;
        useReadinessStore.getState().setReady('msw');
        dispatchE2EEvent('e2e:msw-ready');
    } catch (error) {
        logger.error({ error }, '[E2E Bridge] Failed to initialize E2E environment');
        throw error;
    }
};

/**
 * Dispatches a custom event for E2E test synchronization.
 * Also sets a global flag to allow Playwright's waitForFunction to detect the event
 * even if it fires between poll intervals ("Sticky Flag Pattern").
 */
export const dispatchE2EEvent = (eventName: string, detail: unknown = {}) => {
    logger.info({ eventName, detail }, '[E2E Bridge] Dispatching event');
    
    // Set sticky flag BEFORE dispatching — this ensures once fired, it's always detectable
    const flagKey = `__e2e_${eventName}_fired__`;
    (window as unknown as Record<string, boolean>)[flagKey] = true;
    
    window.dispatchEvent(new CustomEvent(eventName, { detail }));
};

/**
 * Gets the initial session for the application
 * - Returns mock session if __E2E_MOCK_SESSION__ is set
 * - Otherwise returns the provided session (or null)
 */
export const getInitialSession = (fallbackSession: Session | null = null): Session | null => {
    // Priority 1: Real fallback session (from Supabase client or injected by test runner)
    if (fallbackSession) {
        return fallbackSession;
    }

    // Priority 2: Injected Mock Session (only if explicitly enabled AND not using real DB)
    // This allows Live Integration tests (VITE_USE_LIVE_DB) to use the real session in localStorage
    // while still allowing standard E2E tests to use the mock user.
    if (window.__E2E_MOCK_SESSION__ && !ENV.USE_REAL_DATABASE) {
        logger.info('[E2E Bridge] Using mock session (test-user-123)');
        return MOCK_SESSION as Session;
    }

    // Fallback: Return null to allow AuthProvider to fetch from localStorage
    logger.debug({
        hasMockFlag: !!window.__E2E_MOCK_SESSION__,
        useRealDb: ENV.USE_REAL_DATABASE
    }, '[E2E Bridge] Deferring to real session (null returned)');
    return null;
};

// Mock SpeechRecognition for E2E tests - exported for use when MSW is skipped
export class MockSpeechRecognition {
    private isListening = false;
    private resultTimer: NodeJS.Timeout | null = null;

    // Event handlers (Web Speech API standard)
    onstart: ((event: Event) => void) | null = null;
    onresult: ((event: { results: unknown[][]; resultIndex: number }) => void) | null = null;
    onend: ((event: Event) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;

    // Configuration (Web Speech API standard)
    continuous = true;
    interimResults = true;
    lang = 'en-US';

    start(): void {
        logger.info('[MockSpeechRecognition] ▶️ start() called (Silent by default)');

        if (this.isListening) {
            logger.warn('[MockSpeechRecognition] Already listening');
            return;
        }

        this.isListening = true;

        // Register this instance as the active one for manual dispatching
        (window as unknown as E2EWindow).__activeSpeechRecognition = this;

        // Emit start event (immediate)
        setTimeout(() => {
            this.emit('start', {});
        }, 10);

        // SILENT BY DEFAULT
        // No longer auto-emits hardcoded transcripts.
        // Tests must call dispatchMockTranscript('transcript') explicitly.
    }

    stop(): void {
        logger.info('[MockSpeechRecognition] ⏸️ stop() called');

        if (!this.isListening) {
            logger.warn('[MockSpeechRecognition] Not listening');
            return;
        }

        this.isListening = false;

        if (this.resultTimer) {
            clearTimeout(this.resultTimer);
            this.resultTimer = null;
        }

        // Emit final result and end event
        setTimeout(() => {
            this.emit('result', {
                results: [[{
                    transcript: 'Final mock transcript',
                    confidence: 0.95,
                    isFinal: true
                }]],
                resultIndex: 0
            });

            this.emit('end', {});
        }, 100);
    }

    abort(): void {
        logger.info('[MockSpeechRecognition] ⏹️ abort() called');
        this.isListening = false;

        if (this.resultTimer) {
            clearTimeout(this.resultTimer);
            this.resultTimer = null;
        }
    }

    private emit(eventName: string, data: unknown): void {
        const handler = (this as Record<string, unknown>)[`on${eventName}`];
        if (typeof handler === 'function') {
            handler.call(this, data);
        }
    }
}



/**
 * Mock implementation of PrivateWhisper for E2E tests.
 * 
 * PURPOSE:
 * Provides a fake Whisper service with predictable timing for E2E tests.
 * 
 * TIMING:
 * - Simulates 600ms model load (vs real 2-5 seconds)
 * - Progress updates: 0% → 25% → 50% → 75% → 100%
 * 
 * USAGE:
 * Set `window.__E2E_MOCK_LOCAL_WHISPER__ = true` before starting session.
 * TranscriptionService will use this mock instead of real PrivateWhisper.
 * 
 * ARCHITECTURE NOTE (Senior Architect):
 * This mock supports two modes for different testing scenarios:
 * 
 * 1. EVENT-CONTROLLED MODE (Recommended for E2E):
 *    Set window.__E2E_MANUAL_PROGRESS__ = true before test
 *    Then use window.__E2E_ADVANCE_PROGRESS__(progress) to control timing
 *    This is deterministic and avoids flaky timing dependencies.
 * 
 * 2. AUTOMATIC MODE (Fallback for simple tests):
 *    Uses setTimeout delays to simulate realistic loading
 *    Delays: 1s→10%, 2s→50%, 2.5s→100%, 3s→ready
 *    Use only when timing doesn't affect test assertions.
 * 
 * Design: The setTimeout delays in automatic mode are INTENTIONAL simulation
 * of real-world model loading, not arbitrary waits for asynchronous events.
 * 
 * @see frontend/src/services/transcription/modes/PrivateWhisper.ts - Real implementation
 * @see tests/e2e/private-stt.e2e.spec.ts - Uses this mock
 */
class MockPrivateWhisper {
    private onModelLoadProgress: ((progress: number) => void) | undefined;
    private onReady: (() => void) | undefined;
    private onTranscriptUpdate: ((update: { transcript: Transcript }) => void) | undefined;

    constructor(options: TranscriptionModeOptions) {
        this.onModelLoadProgress = options.onModelLoadProgress;
        this.onReady = options.onReady;
        this.onTranscriptUpdate = options.onTranscriptUpdate;
    }

    async init() {
        logger.info('[MockPrivateWhisper] init() called - simulating model load');
        const config = getE2EConfig();

        return new Promise<void>((resolve) => {
            const e2eWindow = window as unknown as E2EWindow;

            // Manual Deterministic Mode
            if (config.progress.mode === 'manual') {
                logger.info('[MockPrivateWhisper] 🛠️ Manual progress mode enabled via E2EConfig');

                if (this.onModelLoadProgress) {
                    this.onModelLoadProgress(0);
                }

                setTimeout(() => {
                    if (this.onModelLoadProgress) {
                        logger.info('[MockPrivateWhisper] Firing initial progress: 0.1');
                        this.onModelLoadProgress(10);
                    }
                }, 50);

                // Expose advance function to E2EConfig and Window
                e2eWindow.__E2E_ADVANCE_PROGRESS__ = (progress: number) => {
                    logger.info(`[MockPrivateWhisper] Advancing progress to ${progress}`);
                    if (this.onModelLoadProgress) this.onModelLoadProgress(progress * 100); // the app takes a percent

                    if (progress >= 1) {
                        logger.info('[MockPrivateWhisper] Download complete via manual advance');
                        if (this.onReady) this.onReady();
                        resolve();
                    }
                };

                // Keep E2EConfig in sync (if advance is missing)
                if (!config.progress.advance) {
                    config.progress.advance = e2eWindow.__E2E_ADVANCE_PROGRESS__;
                }

                return;
            }

            // Fallback: Automatic Time-based Mode with interval for reliable updates
            const progressSteps = [0.1, 0.3, 0.5, 0.7, 0.9, 1.0];
            let stepIndex = 0;

            // Delay first progress by 100ms (React 18 batching fix)
            setTimeout(() => {
                const interval = setInterval(() => {
                    const progress = progressSteps[stepIndex];
                    logger.info(`[MockPrivateWhisper] Auto progress: ${progress}`);

                    if (this.onModelLoadProgress) this.onModelLoadProgress(progress * 100); // the app takes a percent

                    if (progress >= 1.0) {
                        clearInterval(interval);
                        logger.info('[MockPrivateWhisper] Model loaded (auto), triggering onReady');
                        if (this.onReady) this.onReady();
                        resolve();
                    }

                    stepIndex++;
                }, 400); // 400ms per step = ~2.4s total
            }, 100);
        });
    }

    async startTranscription() {
        logger.info('[MockPrivateWhisper] startTranscription() called');
    }

    async stopTranscription() {
        logger.info('[MockPrivateWhisper] stopTranscription() called');
        return '';
    }

    async getTranscript() {
        return '';
    }

    public getEngineType(): string {
        return 'mock';
    }
}

// Exported for use when VITE_SKIP_MSW=true to set up transcript mocking
export const setupSpeechRecognitionMock = () => {
    if (typeof window !== 'undefined') {
        logger.info('[E2E Bridge] Setting up MockSpeechRecognition');
        const e2eWindow = window as unknown as E2EWindow;
        e2eWindow.SpeechRecognition = MockSpeechRecognition;
        e2eWindow.webkitSpeechRecognition = MockSpeechRecognition;

        // Setup MockPrivateWhisper
        e2eWindow.MockPrivateWhisper = MockPrivateWhisper;

        // Helper to dispatch events from Playwright
        e2eWindow.dispatchMockTranscript = (transcript: string, isFinal: boolean = false) => {
            const instance = e2eWindow.__activeSpeechRecognition;
            if (instance && instance.onresult) {
                logger.info({ transcript: redactTranscript(transcript), isFinal }, '[E2E Bridge] Dispatching mock transcript');

                // Construct event matching SpeechRecognitionEvent structure
                const alternative = { transcript: transcript, confidence: 1 };
                const result: MockSpeechResult = [alternative];
                result.isFinal = isFinal;

                const results = [result];

                const event = {
                    resultIndex: 0,
                    results: results,
                    type: 'result'
                };

                instance.onresult(event);
            } else {
                logger.warn('[E2E Bridge] No active SpeechRecognition instance found to dispatch to');
            }
        };

        // Signal that the bridge is fully initialized and dispatchMockTranscript is available
        e2eWindow.__e2eBridgeReady__ = true;
        dispatchE2EEvent('e2e:bridge-ready');
    }
};
