// tests/e2e/helpers.ts
/**
 * This file contains E2E test helper functions for Playwright-based E2E tests.
 * Uses Playwright route interception for network mocking (replacing MSW).
 * 
 * ALIGNED WITH PRESCRIPTIVE MODEL v1.1
 */

import { type Locator, type Page, expect } from '@playwright/test';
import { isExpectedAuthLanding, DEFAULT_AUTH_LANDING, type ExpectedAuthLanding } from './canaryLanding';
import { setupE2EManifest, type E2EWindow, type ProfileFault } from './helpers/setupE2EManifest';
import { MOCK_TRANSCRIPTS } from './fixtures/mockData';
import { createMockSession } from '../../frontend/src/mocks/test-user-utils';
import logger from '../../frontend/src/lib/logger';
import {
  READINESS_REQUIRED_GLOBAL,
  type ReadinessSignal,
} from '../../frontend/src/e2e/signalContract';

export { setupE2EManifest };

/**
 * Shared STT Engine Mock Constants
 * Standardizes the checkAvailability return shape to avoid contract violations.
 */
export const MOCK_STT_AVAILABILITY = {
  isAvailable: true,
  reason: 'E2E Hardened Mock'
};

// Atomic Readiness Signal Registry (Section 7)
export const REQUIRED_GLOBAL = [...READINESS_REQUIRED_GLOBAL] as ReadinessSignal[];

// 2. Infrastructure Helpers
const ANSI = {
  RED: '\x1b[31m',
  YELLOW: '\x1b[33m',
  BOLD: '\x1b[1m',
  RESET: '\x1b[0m',
};

export const debugLog = (msg: string, ...args: unknown[]) => {
  if (process.env.E2E_DEBUG === 'true') {
    if (args.length > 0) {
      logger.info({ args }, `[E2E] ${msg}`);
    } else {
      logger.info(`[E2E] ${msg}`);
    }
  }
};

export async function debugWait<T>(
  description: string,
  promise: Promise<T>,
  debugMode: boolean = process.env.E2E_DEBUG === 'true'
): Promise<T> {
  const stack = new Error().stack;
  const callerLine = stack?.split('\n')[2] || '';
  const callerMatch = callerLine.match(/\/([^/]+):(\d+):\d+\)?$/);
  const callerFile = callerMatch?.[1] || 'unknown';
  const callerLineNum = callerMatch?.[2] || '?';

  if (debugMode) {
    logger.info(`[WAIT START] ${description}`);
  }

  const startTime = Date.now();
  try {
    const result = await promise;
    const duration = Date.now() - startTime;
    if (duration > 5000) {
      logger.warn({ duration, callerFile, callerLineNum }, `⚠️ [WAIT SLOW] ${description}`);
    } else if (debugMode) {
      logger.info(`[WAIT END] ${description} resolved after ${duration}ms`);
    }
    return result;
  } catch (err) {
    const duration = Date.now() - startTime;
    logger.error({ err, duration, callerFile, callerLineNum }, `[WAIT FAIL] ${description} failed`);
    throw err;
  }
}

export const DELAYS = {
  SHORT: 500,
  MEDIUM: 1500,
  LONG: 3000,
};

export function setupBrowserLogging(page: Page) {
  const logs: { type: string; text: string; timestamp: number }[] = [];
  (page as Page & { _e2e_logs: unknown })._e2e_logs = logs;

  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    logs.push({ type, text, timestamp: Date.now() });

    if (logs.length > 100) logs.shift();

    let prefix = '';
    let suffix = '';

    if (type === 'error') {
      prefix = ANSI.RED;
      suffix = ANSI.RESET;
    } else if (type === 'warning') {
      prefix = ANSI.YELLOW;
      suffix = ANSI.RESET;
    }

    const isCI = !!process.env.CI;
    const configLogLevel = process.env.LOG_LEVEL || (isCI ? 'warn' : 'info');
    const priorities: Record<string, number> = { debug: 20, log: 25, info: 30, warn: 40, error: 50 };
    const threshold = priorities[configLogLevel] || 30;
    const currentLevel = priorities[type] || priorities[type === 'warning' ? 'warn' : type] || 30;

    // Always log markers containing brackets [] or the word 'STATE'
    const isDiagnostic = /\[.*\]|STATE|SUBSCRIBE|RESET|E2E/.test(text);

    if (currentLevel >= threshold || isDiagnostic) {
      if (type === 'error') {
        logger.error(`${prefix}[BROWSER ${type}] ${text}${suffix}`);
      } else if (type === 'warning') {
        logger.warn(`${prefix}[BROWSER ${type}] ${text}${suffix}`);
      } else {
        logger.info(`${prefix}[BROWSER ${type}] ${text}${suffix}`);
      }
    }
  });

  page.on('pageerror', (err) => {
    logger.error({ err }, `${ANSI.RED}${ANSI.BOLD}[BROWSER PAGE ERROR] ${err.message}${ANSI.RESET}`);
  });
}

export function setupNetworkTracking(page: Page) {
  const pendingRequests = new Set<string>();
  (page as Page & { _pending_requests: unknown })._pending_requests = pendingRequests;

  page.on('request', (request) => {
    if (request.resourceType() === 'fetch' || request.resourceType() === 'xhr') {
      pendingRequests.add(`${request.method()} ${request.url()}`);
    }
  });

  page.on('requestfinished', (_request) => {
    pendingRequests.delete(`${_request.method()} ${_request.url()}`);
  });

  page.on('requestfailed', (_request) => {
    pendingRequests.delete(`${_request.method()} ${_request.url()}`);
  });
}

// 3. Navigation Helpers
/**
 * Canonical Navigation Helper (Unified Contract)
 * 
 * Performs a standard page navigation and waits for the system-wide
 * interactive barrier [data-app-ready="true"].
 */
export async function goToApp(page: Page, route: string = '/') {
  debugLog(`Navigating to ${route}`);
  await page.goto(route);

  // 🛡️ STRICT ORDERING RULE: Assert origin before ANY storage/forensic access.
  // RC/live workflows may set BASE_URL for deployed proof steps, while local
  // mocked E2E still runs against Playwright's localhost webServer.
  const allowedOrigin = process.env.BASE_URL
    ? new URL(process.env.BASE_URL).origin
    : null;
  const currentOrigin = new URL(page.url()).origin;
  const isLocalPreview = /localhost|127\.0\.0\.1/.test(currentOrigin);
  if (allowedOrigin && currentOrigin !== allowedOrigin && !isLocalPreview) {
    expect(currentOrigin).toBe(allowedOrigin);
  }
  if (!allowedOrigin && !isLocalPreview) {
    expect(currentOrigin).toMatch(/localhost|127\.0\.0\.1/);
  }

  await waitForAppReadySignal(page);
}

/** @deprecated Use goToApp instead. Maintained for spec compatibility during migration. */
export const goToPublicRoute = goToApp;
/** @deprecated Use goToApp instead. Maintained for spec compatibility during migration. */
export const goToInfrastructureRoute = goToApp;

export async function waitForRouteControls(page: Page, route: string, timeout: number = 30000) {
  const pathname = new URL(route, 'http://speaksharp.test').pathname;

  if (pathname === '/session') {
    await page.waitForURL((url) => url.pathname === '/session', { timeout });

    const sessionPage = page.getByTestId('session-page');
    const profileSyncError = page.getByTestId('app-error');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const routeShell = await Promise.race([
        sessionPage.waitFor({ state: 'visible', timeout }).then(() => 'session' as const),
        profileSyncError.waitFor({ state: 'visible', timeout }).then(() => 'profile-error' as const),
      ]);

      if (routeShell === 'session') {
        break;
      }

      logger.warn('[E2E] Profile sync error appeared while waiting for /session; retrying profile hydration.');
      await page.getByRole('button', { name: /retry sync/i }).click();
      await profileSyncError.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);

      if (attempt === 1) {
        await expect(sessionPage).toBeVisible({ timeout });
        break;
      }
    }

    await expect(sessionPage).toBeVisible({ timeout });

    // #1222: the session page is the Private-only overhaul shell. The recorder surface is the fixed shell
    // plus the before-state mic card (or the recorder bar once recording) — there is no engine selector and
    // start/stop are split (`mic-start` / `recorder-stop`).
    await expect(page.getByTestId('session-shell')).toBeVisible({ timeout });
    await expect(
      page.getByTestId('mic-card').or(page.getByTestId('recorder-bar')),
    ).toBeVisible({ timeout });
    return;
  }

  // #1548: /analytics is the legacy alias of /progress; goToApp may report it before the replace-redirect lands.
  if (pathname === '/progress' || pathname === '/analytics') {
    await waitForFeature(page, 'analytics', timeout);
    await expect(page.getByTestId('analytics-dashboard')).toBeVisible({ timeout });
    return;
  }

  if (pathname.startsWith('/progress/session-') || pathname.startsWith('/analytics/session-')) {
    await page.waitForURL('**/progress/session-*', { timeout });
    await expect(page.getByRole('link', { name: /Back to Dashboard/i })).toBeVisible({ timeout });
  }
}

export async function navigateToRoute(page: Page, route: string = '/') {
  await goToApp(page, route);
  const finalPath = new URL(page.url()).pathname;
  await waitForRouteControls(page, finalPath);
}

/** @deprecated Use waitForRouteControls. */
export const waitForRouteReady = waitForRouteControls;

export async function openSessionDetailFromHistoryItem(page: Page, historyItem: Locator) {
  const sessionHref = await historyItem.evaluate((element) => {
    const self = element instanceof HTMLAnchorElement ? element : null;
    const detailLink =
      element.querySelector<HTMLAnchorElement>('[data-testid^="session-detail-link-"]') ??
      element.querySelector<HTMLAnchorElement>('a[href^="/progress/session-"]') ??
      element.querySelector<HTMLAnchorElement>('a[href^="/progress/"]');

    return self?.getAttribute('href') ?? detailLink?.getAttribute('href') ?? null;
  });

  expect(sessionHref).toMatch(/^\/progress\/session-/);
  await navigateToRoute(page, sessionHref!);
  await page.waitForURL('**/progress/session-*');
}







// 4. Auth & Readiness Helpers (Section 7)
/**
 * Real login for the canary.
 *
 * `expectedPath` is the REQUIRED post-login destination and defaults to `/practice` — the authenticated
 * default for an ordinary login with no requested deep-link (the rollout flag was retired in #1022, and
 * the canary had retained the pre-/practice assertion). A caller that intentionally begins from a
 * protected deep-link must pass its explicit destination (e.g. `'/session'`, or `ANALYTICS_SESSION_LANDING`
 * for `/analytics/:sessionId`). The match is exact (string) or pattern (RegExp) — NEVER a broad
 * "any authenticated route", so a regression that lands an ordinary login on /session or /analytics fails.
 */
export async function canaryLogin(
  page: Page,
  email?: string,
  password?: string,
  expectedPath: ExpectedAuthLanding = DEFAULT_AUTH_LANDING,
) {
  if (!email || !password) {
    throw new Error('[CANARY] Missing credentials for canaryLogin');
  }

  debugLog(`[CANARY] Performing real login for ${email}...`);
  await page.goto('/auth/signin');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole('button', { name: /sign in|log in/i }).click();

  // Poll the redirect until it settles on the REQUIRED destination (exact string / RegExp) — never a
  // broad any-authenticated-route match. On timeout the message names the expected path; the trace/URL
  // shows where it actually landed.
  await expect
    .poll(() => isExpectedAuthLanding(new URL(page.url()).pathname, expectedPath), {
      message: `[CANARY] ordinary login must land on ${String(expectedPath)} (the authenticated default), not any other authenticated route`,
      timeout: 30000,
    })
    .toBe(true);
  await waitForAppReady(page);
}

export async function waitForApp(page: Page) {
  await page.goto('/');
  await page.waitForSelector('#root', { timeout: 15000 });
  await waitForAppReady(page);
}


export async function waitForAppVisibleReady(page: Page, timeout: number = 45000) {
  debugLog('Awaiting deterministic VISIBLE APP BARRIER...');

  // data-app-ready means React boot/render path reached.
  await page.locator('html[data-app-ready="true"]').waitFor({
    state: 'attached',
    timeout
  });

  // data-app-visible-ready means the route shell has committed visible content.
  await page.locator('html[data-app-visible-ready="true"]').waitFor({
    state: 'attached',
    timeout
  });

  await page.waitForFunction(() => {
    const shell = document.querySelector('[data-testid="app-main"], main, #root');
    const visibleText = document.body?.innerText?.trim() ?? '';
    return Boolean(shell) && visibleText.length > 0;
  }, undefined, { timeout });
}

/** @deprecated Use waitForAppVisibleReady. */
export const waitForAppReadySignal = waitForAppVisibleReady;
/** @deprecated Use waitForAppVisibleReady. */
export const waitForAppReady = waitForAppReadySignal;

/**
 * Deterministic Profile Readiness Signal
 * Awaits the data-profile-ready="true" signal set by TranscriptionProvider.
 */
export async function waitForProfileReady(page: Page, timeout: number = 30000) {
  debugLog('Awaiting profile hydration barrier...');
  await page.waitForFunction(() => {
    return document.documentElement.getAttribute('data-profile-ready') === 'true';
  }, { timeout });
}

export async function waitForPersistenceSignal(page: Page, timeout: number = 30000) {
  debugLog('Awaiting session persistence signal...');
  await expect(page.locator('html')).toHaveAttribute('data-session-persisted', 'true', { timeout });
}

export async function waitForFeature(page: Page, feature: ReadinessSignal, timeout: number = 30000) {
  debugLog(`Waiting for feature readiness: ${feature}`);
  await page.waitForFunction(
    (f) => {
      const s = (window as unknown as { __APP_READY_STATE__: Record<string, boolean> }).__APP_READY_STATE__;
      return s && typeof s === 'object' && s[f] === true;
    },
    feature,
    { timeout }
  );
}

export async function waitForAppAndFeatures(page: Page, features: ReadinessSignal[], timeout: number = 30000) {
  const required = [...REQUIRED_GLOBAL, ...features];
  debugLog(`Waiting for composite readiness: ${required.join(', ')}`);
  await page.waitForFunction(
    (args) => {
      const { reqs } = args as { reqs: string[] };
      const s = (window as unknown as { __APP_READY_STATE__: Record<string, boolean | Record<string, number>> }).__APP_READY_STATE__;
      return s && typeof s === 'object' && reqs.every(k => s[k] === true);
    },
    { reqs: required },
    { timeout }
  );
}

export async function dumpReadinessState(page: Page) {
  const state = await page.evaluate(() => (window as unknown as { __APP_READY_STATE__: unknown }).__APP_READY_STATE__);
  logger.info({ state }, '[E2E DEBUG] Readiness State Dump:');
}

/**
 * @deprecated Use waitForFeature(page, 'analytics')
 */
export async function waitForAnalyticsReady(page: Page, timeout: number = 30000) {
  return waitForFeature(page, 'analytics', timeout);
}

export async function programmaticLoginWithRoutes(
  page: Page,
  options: {
    projectRef?: string;
    supabaseUrl?: string;
    userType?: 'free' | 'pro';
    emptySessions?: boolean;
    debug?: boolean;
    mockProfile?: Record<string, unknown>;
    /** #1047: seed a specific saved-session set (e.g. transcript_state variants). */
    sessions?: Partial<import('../support/factories/session.factory').MockSession>[];
    /** #1047 U3: seed Progress rows into the authoritative in-browser Supabase test client. */
    progressFixtures?: import('./helpers/setupE2EManifest').ProgressFixtures;
    practicePrivacy?: import('./helpers/setupE2EManifest').PracticePrivacyFixture;
    /**
     * CO016: make the injected client's `user_profiles` read fail from the very first query, BEFORE login reaches
     * profile readiness. The profile never becomes ready, so the readiness wait is skipped. The fault survives
     * reloads until the spec clears it (see `clearProfileFault` in error-states.e2e.spec.ts).
     */
    profileFault?: ProfileFault;
    /** A1-2: keep the app's recovery draft across reloads, as a real browser does (see setupE2EManifest). */
    preserveRecoveryDraftAcrossLoads?: boolean;
    /** The test exercises admission refusal; a blocked shell is not app-ready. */
    expectOccupiedApp?: boolean;
  } = {}
) {
  const {
    projectRef: optRef,
    supabaseUrl: optUrl,
    userType = 'free',
    emptySessions = false,
    debug = false,
    mockProfile,
    sessions,
    progressFixtures,
    practicePrivacy,
    profileFault,
    preserveRecoveryDraftAcrossLoads,
    expectOccupiedApp,
  } = options;
  let projectRef = optRef || 'yxlapjuovrsvjswkwnrk';
  const supabaseUrl = optUrl || process.env.VITE_SUPABASE_URL;

  if (supabaseUrl && !optRef) {
    try {
      const urlObj = new URL(supabaseUrl);
      projectRef = urlObj.hostname.split('.')[0];
    } catch (err) {
      logger.warn({ err }, '[API Auth] Could not parse Supabase URL for project ref.');
    }
  }

  // Tier-Aware Mock: Create session with deterministic token for MSW branching
  const session = createMockSession({}, userType);

  const authStorage = {
    [`sb-${projectRef}-auth-token`]: JSON.stringify(session),
    // The production-like E2E build can be compiled with a real Supabase URL
    // while Playwright loads .env.test in the runner process. Seed both known
    // project refs so AuthProvider and route mocks agree without app bypasses.
    'sb-yxlapjuovrsvjswkwnrk-auth-token': JSON.stringify(session),
    'sb-mock-auth-token': JSON.stringify(session)
  };

  const { setupE2EMocks } = await import('./mock-routes');
  await setupE2EMocks(page, { userType, emptySessions, profile: mockProfile, sessions });

  setupBrowserLogging(page);
  setupNetworkTracking(page);

  // Harden:setupE2EManifest now correctly inlines the mock registry in the browser context.
  // We default to 'mock' for ALL users in E2E to ensure CI stability (avoiding heavy WASM crashes).
  await setupE2EManifest(page, {
    engineType: 'mock',
    debug: !!debug,
    userType,
    mockProfile,
    emptySessions,
    // #1047: the app (mock engine) reads sessions from the manifest's in-browser DB, so the seed must reach
    // HERE — not only the page.route layer — to appear in getSessionHistory / the /analytics/:id detail.
    sessions,
    progressFixtures,
    practicePrivacy,
    preserveRecoveryDraftAcrossLoads,
    storage: authStorage
  });

  if (profileFault) {
    // Armed before the first navigation, so the very first profile query already fails. A cleared marker in
    // sessionStorage keeps the fault from re-arming on a later reload once the spec has cleared it.
    await page.addInitScript((fault) => {
      if (window.sessionStorage.getItem('__e2e_profile_fault_cleared_co016') !== '1') {
        (window as unknown as { __E2E_PROFILE_FAULT_CO016__?: string }).__E2E_PROFILE_FAULT_CO016__ = fault;
      }
    }, profileFault);
  }

  await page.goto('/');
  if (expectOccupiedApp) return session;
  await waitForAppReady(page);
  if (!profileFault) await waitForProfileReady(page);
  return session;
}

export async function verifyCredentialsAndInjectSession(
  page: Page,
  email: string,
  password: string,
  userType: 'free' | 'pro' = 'pro'
) {
  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    throw new Error('[LIVE AUTH] VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are required.');
  }

  setupBrowserLogging(page);
  setupNetworkTracking(page);

  const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });

  const body = await response.json() as { access_token?: string; user?: unknown; error_description?: string; msg?: string };
  if (!response.ok || !body.access_token || !body.user) {
    throw new Error(`[LIVE AUTH] Credential verification failed (${response.status}): ${body.error_description || body.msg || 'unknown error'}`);
  }

  let projectRef = 'yxlapjuovrsvjswkwnrk';
  try {
    const urlObj = new URL(supabaseUrl);
    projectRef = urlObj.hostname.split('.')[0];
  } catch (err) {
    logger.warn({ err }, '[LIVE AUTH] Could not parse Supabase URL for project ref.');
  }

  await setupE2EManifest(page, {
    engineType: 'real',
    storage: {
      [`sb-${projectRef}-auth-token`]: JSON.stringify(body)
    }
  });

  await page.goto('/');
  await waitForAppReady(page);
  await waitForProfileReady(page).catch((err) => {
    logger.warn({ err, userType }, '[LIVE AUTH] Profile readiness did not settle before route assertions.');
  });

  return body;
}

/**
 * The point results the take on screen STORED, in point order. PO 2026-12-23 (item 7): the browser-test build has no meaning
 * model, so the page says "Meaning unverified" for every point; the stored keyword verdicts still prove which set was scored.
 */
export async function storedPointVerdicts(page: Page, sessionId?: string): Promise<Array<{ label: string; verdict: string }>> {
  return page.evaluate(async (given) => {
    const id = given ?? document.documentElement.getAttribute('data-session-persisted-id');
    type Rows = { data: Array<Record<string, unknown>> | null };
    const sb = (window as unknown as { supabase: { from: (t: string) => { select: (c: string) => { eq: (k: string, v: unknown) => PromiseLike<Rows> } } } }).supabase;
    const rows = async (table: string, columns: string, key: string, value: unknown) => (await sb.from(table).select(columns).eq(key, value)).data ?? [];
    const session = (await rows('objective_session', 'id, brief_id', 'source_session_id', id))[0];
    if (!session) return [];
    const points = (await rows('objective_brief_point', 'id, label, sort_order', 'brief_id', session.brief_id))
      .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    const evidence = await rows('objective_evidence', 'brief_point_id, verdict', 'session_id', session.id);
    return points.map((point) => ({ label: String(point.label), verdict: String(evidence.find((row) => row.brief_point_id === point.id)?.verdict ?? 'none') }));
  }, sessionId ?? null);
}

// 5. Simulation Helpers
export async function simulateTranscription(page: Page, text: string, isFinal: boolean = true) {
  await page.evaluate(({ transcription, final }) => {
    // Define bridge interface locally for type-safe access
    const win = window as unknown as E2EWindow;
    // Prefer the harness-owned bridge. App.tsx may add a diagnostic bridge
    // method too, but the harness bridge knows how to fall back across all
    // mocked product modes.
    if (win.__SS_E2E_BRIDGE__?.emitTranscript) {
      win.__SS_E2E_BRIDGE__.emitTranscript(transcription, final);
    } else if (win.__SS_E2E__?.emitTranscript) {
      win.__SS_E2E__.emitTranscript(transcription, final);
    } else if (typeof win.dispatchMockTranscript === 'function') {
      win.dispatchMockTranscript(transcription, final);
    }

  }, { transcription: text, final: isFinal });
}

export function attachLiveTranscript(page: Page) {
  page.on('console', msg => {
    const text = msg.text();
    if (text.includes('[Transcription]')) {
      logger.info(`[LIVE TRANSCRIPT] ${text}`);
    }
  });
}

export async function mockLiveTranscript(
  page: Page,
  transcriptLines: string[] | { text: string; speaker?: string }[] | keyof typeof MOCK_TRANSCRIPTS
) {
  let lines: (string | { text: string; speaker?: string })[];
  if (Array.isArray(transcriptLines)) {
    lines = transcriptLines;
  } else {
    lines = MOCK_TRANSCRIPTS as unknown as string[];
  }

  for (const line of lines) {
    const text = typeof line === 'string' ? line : line.text;
    const speaker = typeof line === 'string' ? undefined : line.speaker;

    // Simplification: Inject speaker labels into text for the bridge
    const payload = speaker ? `${speaker}: ${text}` : text;

    await simulateTranscription(page, payload, false);
    await page.waitForTimeout(50);
  }

  const lastLine = lines[lines.length - 1];
  const lastText = typeof lastLine === 'string' ? lastLine : lastLine.text;
  const lastSpeaker = typeof lastLine === 'string' ? undefined : lastLine.speaker;
  const lastPayload = lastSpeaker ? `${lastSpeaker}: ${lastText}` : lastText;

  await simulateTranscription(page, lastPayload, true);
}

/**
 * #1184: Private is the ONLY transcription engine — the Private/Browser/Cloud selector was removed, so
 * there is nothing to choose. The recorder card now shows a static Private indicator (the default and
 * only engine). This helper is retained as a single honest checkpoint that the session is on Private;
 * the `mode` parameter defaults to 'private' and any stale caller asking for another engine fails loud.
 */
export async function selectTranscriptionEngine(page: Page, mode: 'private' = 'private') {
  if (mode !== 'private') {
    throw new Error(`[#1184] Private is the only engine — cannot select '${mode}'. Update this test to the Private-only surface.`);
  }
  // #1222: the session page is Private-only with NO engine selector — the recorder surface itself is the
  // confirmation. On the new page the before-state mic card (`mic-card`) is the Private recorder; there is
  // nothing to select. Confirm the recorder surface is present (mic card before, or the recorder bar once
  // recording), rather than the removed `stt-mode-select`.
  await expect(
    page.getByTestId('mic-card').or(page.getByTestId('recorder-bar')),
  ).toBeVisible({ timeout: 15_000 });
}

/**
 * #1231: start a recording on the new session page. Start (before-state `mic-start`) and stop
 * (during-state `recorder-stop`) are SPLIT — there is no single toggle and no `data-recording` attribute.
 * Recording state is read from the runtime signal + the shell's `data-session-state`.
 */
export async function startRecording(page: Page) {
  await waitForModelReady(page);
  await page.getByTestId('mic-start').click();
  await Promise.race([
    page.waitForSelector('html[data-runtime-state="RECORDING"]', { timeout: 15_000 }),
    page.waitForSelector('[data-testid="session-shell"][data-session-state="during"]', { timeout: 15_000 }),
  ]);
}

/** #1231: stop the active recording (during-state `recorder-stop`). Callers assert the post-save surfaces. */
export async function stopRecording(page: Page) {
  await page.getByTestId('recorder-stop').click();
}

export async function waitForToast(page: Page, message: string | RegExp) {
  const toast = page.locator('li[data-sonner-toast]');
  if (typeof message === 'string') {
    await expect(toast).toContainText(message);
  } else {
    await expect(toast).toHaveText(message);
  }
}

export async function waitForE2EEvent(page: Page, eventName: string, timeout: number = 10000) {
  await page.waitForFunction((name) => {
    return (window as unknown as Record<string, boolean | undefined>)[`__e2e_${name}_fired__`] === true;
  }, eventName, { timeout });
}

/**
 * Deterministic Transcription Service Signal Awaiter
 * Monitors the authoritative __E2E_PROBE__ buffer for specific semantic signals.
 */
export async function waitForTranscriptionService(page: Page, event: string = 'ENGINE_READY', timeout: number = 15000) {
  await page.waitForFunction(({ ev }) => {
    const win = (window as unknown as Record<string, unknown>);
    const probes = win.__E2E_PROBE__ as Array<{ event: string }> | undefined;
    return probes?.some(e => e.event === ev);
  }, { ev: event }, { timeout });
}

/**
 * Deterministic Model Readiness Signal
 * Awaits the global data-model-status="ready" signal set by SessionPage.
 */
export async function waitForModelReady(page: Page, timeout: number = 30000) {
  await page.waitForFunction(() => {
    const root = document.documentElement;
    const runtimeState = root.getAttribute('data-runtime-state');
    const sttReady = root.getAttribute('data-stt-ready');
    const legacyModelStatus = root.getAttribute('data-model-status');

    return (
      sttReady === 'true' ||
      runtimeState === 'READY' ||
      runtimeState === 'RECORDING' ||
      legacyModelStatus === 'ready'
    );
  }, { timeout });
}

export async function capturePage(page: Page, filename: string, folder: string = 'screenshots') {
  const path = `tests/e2e/screenshots/${folder}/${filename}`;
  await page.screenshot({ path, fullPage: true });
}

/**
 * Diagnostic Probe Helpers (v0.6.3)
 */
export async function getProbe(page: Page): Promise<Array<Record<string, unknown>>> {
  return await page.evaluate(() => (window as unknown as Record<string, unknown>).__E2E_PROBE__ as Array<Record<string, unknown>> || []);
}

export async function clearProbe(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as Record<string, unknown>).__E2E_PROBE__ = []; });
}
