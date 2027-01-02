import React, { Suspense, useEffect } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigationType } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { useCheckoutNotifications } from '@/hooks/useCheckoutNotifications';
import Navigation from './components/Navigation';
import { ProtectedRoute } from './components/ProtectedRoute';
import { TrialServiceBoundary } from './components/TrialServiceBoundary';
import { useCachedUsageLimit } from '@/hooks/useUsageLimit';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { SingleBrowserInstance } from '@/components/SingleBrowserInstance';
import { PostAuthContinue } from './components/practice/practiceRouting';
import { AuthIndexRedirect } from './components/AuthIndexRedirect';
import { canonicalProgressPath } from './lib/sessionRoute';
import { AuthAwareRoot } from './components/AuthAwareRoot';
import { PracticeSurfaceProvider } from './components/practice/PracticeSurfaceContext';
import { FeedbackOpenerProvider } from './contexts/FeedbackOpenerContext';
import { ProfileGuard } from './components/ProfileGuard';
import ErrorBoundary from '@/components/ErrorBoundary';
import { JourneyRouteTelemetry } from '@/components/JourneyRouteTelemetry';
import { StaleChunkBootClear } from '@/components/StaleChunkBootClear';
import SttIdentityBadge from '@/components/SttIdentityBadge';
import { MeaningDownloadHandover } from '@/components/session/MeaningDownloadBar';
import { motion } from 'framer-motion';
import { PageTransition } from './components/ui/PageTransition';
import { useReadinessStore } from '@/stores/useReadinessStore';
import { useCriticalQueries } from './hooks/useCriticalQueries';
import { useProgressReconciliation } from './hooks/useProgressReconciliation';
import { SSE2EWindow } from './config/TestFlags';
import type { TranscriptionState, TranscriptionEvent } from './services/transcription/TranscriptionFSM';
import { setAppVisibleReady } from '@/lib/forensicAnchors';
import { useSessionStore } from '@/stores/useSessionStore';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { noteStoppedTake } from '@/services/stoppedTakeHint';
import { currentTakeLeaseId, waitForTakeLeaseRelease } from '@/services/recordingLease';
import { stopPathState } from '@/services/signOutTakeSettlement';
import { areInternalRoutesEnabled } from '@/config/internalRoutes';
import logger from '@/lib/logger';
import { useRouteExitIntentRetirement } from '@/hooks/useRouteExitIntentRetirement';
import { useJourneyBoundary } from '@/hooks/useJourneyBoundary';

const showTestModeBadge =
  !import.meta.env.PROD &&
  (import.meta.env.MODE === 'test' || import.meta.env.VITE_TEST_MODE === 'true');

/**
 * ARCHITECTURE:
 * RouteReadinessManager handles the final signal for E2E determinism.
 * It monitors critical queries (Auth, Profile) and sets the store state.
 */
const RouteReadinessManager: React.FC = () => {
  const { isResolved } = useCriticalQueries();
  const setReady = useReadinessStore(s => s.setReady);
  const location = useLocation();

  useEffect(() => {
    if (isResolved) {
      // Wrap in requestAnimationFrame to ensure the DOM is painted 
      // before signaling route readiness to E2E tests.
      requestAnimationFrame(() => {
        setReady('router');
      });
    }
  }, [isResolved, setReady, location.pathname]);

  return null;
};

/**
 * #1045 durable Progress recovery — headless. Runs once per authenticated user (after their session list
 * loads) to record any completed session whose evaluation was dropped at save time. Non-fatal, renders
 * nothing.
 */
const ProgressReconciler: React.FC = () => {
  // PO 2026-11-14 payment wall: reconciliation reads saved sessions and writes evaluations, so it runs only
  // while the server's latest entitlement answer permits product access (never for an expired, unpaid account).
  // Cache-only: it reuses the answer a walled route fetched and adds no server call of its own.
  // Signed out it still mounts: the hook then only publishes the resolved anonymous Start gate ('').
  const { user } = useAuthProvider();
  const access = useCachedUsageLimit();
  const permitted = access.data?.can_start === true && !access.error;
  return !user || permitted ? <ProgressReconcilerRun /> : null;
};

const ProgressReconcilerRun: React.FC = () => {
  useProgressReconciliation();
  return null;
};

// Lazy load pages for better performance
const PracticePage = React.lazy(() => import('./pages/PracticePage'));
const SessionPage = React.lazy(() => import('./pages/SessionPage'));
const AnalyticsPage = React.lazy(() => import('./pages/AnalyticsPage'));
const SignInPage = React.lazy(() => import('./pages/SignInPage'));
const AuthPage = React.lazy(() => import('./pages/AuthPage'));
const ResetPasswordPage = React.lazy(() => import('./pages/ResetPasswordPage'));
const DesignSystemPage = React.lazy(() => import('./pages/DesignSystemPage'));
const OpsStatusPage = React.lazy(() => import('./pages/OpsStatusPage').then(module => ({ default: module.OpsStatusPage })));
const PricingPage = React.lazy(() => import('./pages/PricingPage').then(module => ({ default: module.PricingPage })));
const AccountPage = React.lazy(() => import('./pages/AccountPage'));
const AccountDeletionPage = React.lazy(() => import('./pages/AccountDeletionPage'));
const TranscriptionProvider = React.lazy(() => import('./providers/TranscriptionProvider').then(module => ({ default: module.TranscriptionProvider })));
const NotFoundPage = React.lazy(() => import('./pages/NotFoundPage').then(module => ({ default: module.NotFoundPage })));
const HelpPage = React.lazy(() => import('./pages/HelpPage'));
const TermsPage = React.lazy(() => import('./pages/LegalPage').then(module => ({ default: module.TermsPage })));
const PrivacyPage = React.lazy(() => import('./pages/LegalPage').then(module => ({ default: module.PrivacyPage })));

/**
 * #1643: the account-deletion page holds an acknowledged deletion's status capability in its own state. Under ProfileGuard,
 * losing auth swaps the wrapper (ProfileProvider -> Fragment) and remounts the page, which drops that state and hides the
 * status-recovery control; a failed profile fetch would replace the page with the global error screen. The page needs only
 * AuthProvider, so on this one path the shell renders without ProfileGuard. Every other route keeps it.
 */
export const ACCOUNT_DELETION_PATH = '/account/delete';
const ProfileBoundary: React.FC<{ pathname: string; children: React.ReactNode }> = ({ pathname, children }) =>
  pathname === ACCOUNT_DELETION_PATH ? <>{children}</> : <ProfileGuard>{children}</ProfileGuard>;

const InternalRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return areInternalRoutesEnabled() ? <>{children}</> : <NotFoundPage />;
};

/**
 * #1548: `/progress` is the canonical user-facing route; `/analytics` and `/analytics/:sessionId` are legacy aliases.
 * A replace-redirect (no extra history entry) keeps the session segment, query, hash and router state, so saved and
 * bookmarked links keep resolving to the same page. Signed out, it redirects first and the canonical route's
 * ProtectedRoute then carries query, hash and state through sign-in (postAuthDestination.routing.test.tsx).
 */
export const LegacyProgressRedirect: React.FC = () => {
  const location = useLocation();
  const to = `${canonicalProgressPath(location.pathname)}${location.search}${location.hash}`;
  return <Navigate to={to} state={location.state} replace />;
};

const PageLoader = () => (
  <div className="min-h-[calc(100vh-var(--header-height))] w-full bg-background px-4 pb-16 pt-28">
    <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-4">
        <div className="h-7 w-56 rounded-lg bg-white shadow-sm" />
        <div className="h-4 w-80 max-w-full rounded bg-white shadow-sm" />
        <div className="mt-6 h-12 rounded-xl border border-border bg-white shadow-sm" />
        <div className="h-80 rounded-2xl border border-border bg-white shadow-sm" />
      </div>
      <div className="hidden h-80 rounded-2xl border border-border bg-white shadow-sm lg:block" />
    </div>
  </div>
);

interface ExitIntent { search: string; hash: string; savedBefore: string | null }

/** The one URL change a pending exit survives: the page noting the take THIS Stop just saved (`?review=<its id>`), nothing else. */
const notesThisSave = (intent: ExitIntent, location: { search: string; hash: string }): boolean => {
  const saved = useSessionStore.getState().completedSessionId;
  if (saved === null || saved === intent.savedBefore || location.hash !== intent.hash) return false;
  const was = new URLSearchParams(intent.search);
  const now = new URLSearchParams(location.search);
  if (now.get('review') !== saved) return false;
  was.delete('review');
  now.delete('review');
  return now.toString() === was.toString();
};

const App: React.FC = () => {
  const location = useLocation();
  const isListening = useSessionStore(state => state.isListening);
  const [isMobileViewport, setIsMobileViewport] = React.useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  );
  const isSessionRoute = location.pathname.startsWith('/session');
  const toastOffset = isMobileViewport
    ? "5.25rem"
    : (isSessionRoute ? "1.5rem" : "4.75rem");

  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const updateViewport = () => setIsMobileViewport(query.matches);
    updateViewport();
    query.addEventListener('change', updateViewport);
    return () => query.removeEventListener('change', updateViewport);
  }, []);

  useEffect(() => {
    if (!isListening) return;

    // UX-NAV-1: a hard navigation (URL bar, refresh, tab close) cannot await the async
    // Private stop→decode→save, so the in-progress transcript is lost. We can't save the
    // full session here, but we CAN synchronously persist a CONTENT-FREE recovery draft
    // (counts and recording state only, never transcript text: #1306) to localStorage
    // before the page unloads, so the next load can report the interrupted take. Write
    // it in both `pagehide` (fires on real teardown, incl. bfcache) and `beforeunload`
    // (where the snapshot is freshest) — the write is idempotent and cleared on a normal
    // stop+save, so it never resurrects an already-saved session.
    const flushRecoveryDraft = () => {
      try {
        speechRuntimeController.persistActiveRecoveryDraft();
      } catch (error) {
        logger.error({ error }, '[App] Failed to persist recovery draft on unload');
      }
    };

    // U20: this page is going, so its take has stopped. Leave that for this tab's next page, which may have to wait.
    const leave = (event: PageTransitionEvent) => {
      flushRecoveryDraft();
      const take = event.persisted ? null : speechRuntimeController.takeBeingRecorded();
      if (take) noteStoppedTake(take);
    };

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      flushRecoveryDraft();
      event.preventDefault();
      event.returnValue = '';
    };

    // `visibilitychange`→hidden is the most reliable "page is going away" signal (it fires for
    // tab close, app switch, and navigation where beforeunload/pagehide can be unreliable).
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushRecoveryDraft();
    };

    // Belt-and-suspenders: a throttled heartbeat persists the content-free draft DURING recording,
    // so a hard reload / crash still reports the interrupted take even if no unload event fires (the
    // prior unload-only approach failed the real-auth reload proof). It does NOT restore transcript
    // text (#1306; work point 2, D5). localStorage writes are cheap and idempotent;
    // persistActiveRecoveryDraft no-ops until there is non-empty transcript.
    const heartbeat = window.setInterval(flushRecoveryDraft, 2000);

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isListening]);

  // J5.b: ONE exit intent at a time, bound to the destination the person confirmed. It is dropped, and never navigates or
  // reports, once the route or the account changes, the app unmounts or a newer recording takes over.
  const { user } = useAuthProvider();
  const accountId = user?.id ?? null;
  const exitIntentRef = React.useRef<ExitIntent | null>(null);
  const [leaving, setLeaving] = React.useState(false);
  const navigationType = useNavigationType();
  const dropExitIntent = React.useCallback(() => {
    exitIntentRef.current = null;
    setLeaving(false);
  }, []);
  useEffect(() => dropExitIntent, [location.pathname, accountId, dropExitIntent]);
  useEffect(() => {
    const intent = exitIntentRef.current;
    if (intent && !(navigationType === 'REPLACE' && notesThisSave(intent, location))) dropExitIntent();
  }, [location, navigationType, dropExitIntent]);

  useEffect(() => {
    if ((!isListening && !leaving) || !isSessionRoute) return;

    const handleDocumentClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;

      const nextUrl = new URL(anchor.href, window.location.href);
      if (nextUrl.origin !== window.location.origin || nextUrl.pathname === '/session') return;

      event.preventDefault();
      event.stopPropagation();
      if (exitIntentRef.current !== null) return; // already leaving: the first confirmed destination stands

      const shouldLeave = window.confirm(
        'A recording is still active. Stop and save this session before leaving?'
      );
      if (!shouldLeave) return;

      const intent: ExitIntent = {
        search: location.search, hash: location.hash, savedBefore: useSessionStore.getState().completedSessionId,
      };
      const leavingLease = currentTakeLeaseId();
      const endIntent = () => {
        if (exitIntentRef.current !== intent) return false;
        dropExitIntent();
        const lease = currentTakeLeaseId();
        return lease === null || lease === leavingLease; // a newer recording's lease: this exit is no longer the person's
      };
      exitIntentRef.current = intent;
      setLeaving(true);

      void speechRuntimeController.stopRecording()
        // The next page is refused ("open elsewhere") until the server knows this recording has ended.
        .then(() => waitForTakeLeaseRelease())
        .then(() => {
          if (!endIntent() || stopPathState() === 'live') return; // never leave while any recording is live or starting
          window.location.assign(nextUrl.href);
        })
        .catch((error) => {
          logger.error({ error }, '[App] Failed to stop recording before route exit');
          if (!endIntent()) return;
          window.alert('We could not stop and save the recording yet. Please stop the session before leaving.');
        });
    };

    document.addEventListener('click', handleDocumentClick, true);
    return () => document.removeEventListener('click', handleDocumentClick, true);
  }, [isListening, isSessionRoute, leaving, location.search, location.hash, dropExitIntent]);

  // --- E2E AUTHORITATIVE SIGNALING ---

  // Forensic Side-Car Activation (v0.6.15)
  // __SS_E2E__ is injected by setupE2EManifest's addInitScript BEFORE the app mounts.
  useEffect(() => {
    const g = window as unknown as SSE2EWindow;

    if (typeof window !== 'undefined' && g.__SS_E2E__) {
      void import('@/services/transcription/SessionManager').then(({ sessionManager }) => {
        const getService = () => sessionManager.getActiveService();
        const getController = () => g.__TRANSCRIPTION_SERVICE__;

        // Forensic Side-Car — Scoped to App.tsx, does NOT touch TestFlags.ts
        type ForensicBridge = typeof g.__SS_E2E__ & {
          startRecording?: () => void;
          stopRecording?: () => void;
          getFSMState?: () => string;
          destroyService?: () => Promise<void>;
          onStateChange?: (cb: (state: string) => void) => (() => void) | void;
          pauseAtState: (state: TranscriptionState) => void;
        };

        const bridge = (g.__SS_E2E__ || { isActive: true }) as ForensicBridge;

        bridge.startRecording = () => { void getController()?.startRecording(); };
        bridge.stopRecording = () => { void getController()?.stopRecording(); };
        bridge.getFSMState = () => getService()?.fsm.getState() || 'IDLE';
        bridge.destroyService = () => sessionManager.destroySession();
        bridge.emitTranscript = (text: string, isFinal: boolean = true) => {
          const activeCallbacks = g.__SS_E2E__?._activeCallbacks;
          activeCallbacks?.onTranscriptUpdate?.({
            transcript: isFinal ? { final: text } : { partial: text },
            isFinal,
            isPartial: !isFinal,
            timestamp: Date.now(),
          });
        };
        bridge.onStateChange = (cb) => {
          const s = getService();
          return s?.fsm.subscribe(cb);
        };
        bridge.pauseAtState = (state: TranscriptionState) => {
          const s = getService();
          if (s && s.fsm) {
            // Diagnostic hook: Intercept transition to the target state
            const originalTransition = s.fsm.transition.bind(s.fsm);
            s.fsm.transition = (params: TranscriptionEvent) => {
              if (params.type === 'ENGINE_INIT_SUCCESS' && state === 'ENGINE_INITIALIZING') {
                logger.debug(`[TRACE] Pausing mid-transition as requested: ${state}`);
                return true; // Halt transition (Deterministic pause)
              }
              return originalTransition(params);
            };
          }
        };

        g.__SS_E2E__ = bridge;
        logger.debug('[App] ✅ Forensic E2E Bridge activated (0.6.15-HARDENED)');
      });
    }
  }, []);

  // 2. Layout Readiness
  useEffect(() => {
    useReadinessStore.getState().setReady('layout');
    document.body.classList.add('app-loaded');
    
    // 🛡️ AUTHORITATIVE BOOT BARRIER: React App Shell is mounted and interactive.
    // Signal now managed centrally in main.tsx (Final Directive v0.8.3).
  }, []);

  // 1. Reset route readiness on navigation
  useEffect(() => {
    useReadinessStore.getState().resetRouterReady();
    setAppVisibleReady(false);
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const visibleText = document.body?.innerText?.trim() ?? '';
        setAppVisibleReady(visibleText.length > 0);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname]);

  // ✅ STRUCTURAL FIX: Hard Termination Boundary (Step 4)
  // Ensure the engine is definitively destroyed ONLY on route exit.
  // #1419 — the departing click is retired by the route-exit authority, extracted so a casualty can
  // drive the real hook rather than a copy of it in a test file.
  useRouteExitIntentRetirement(location.pathname);

  // #1259 — a journey begins where the user enters a product. Without this, `beginJourney` had no
  // production caller and one lazily minted journey covered every visit for the life of the tab.
  useJourneyBoundary(location.pathname);

  const prevPathRef = React.useRef(location.pathname);
  const routeExitVersionRef = React.useRef(0);
  useEffect(() => {
    const prevPath = prevPathRef.current;
    const currentPath = location.pathname;
    
    // Logic: If leaving /session -> Hard Termination
    if (prevPath === '/session' && currentPath !== '/session') {
      const routeExitVersion = ++routeExitVersionRef.current;

      logger.debug(`[DIAGNOSTIC] 🏁 Route Exit Detected: ${prevPath} -> ${currentPath}`);
      void import('@/services/transcription/SessionManager').then(({ sessionManager }) => {
        const activeService = sessionManager.getActiveService();
        logger.debug(`[DIAGNOSTIC] 🧨 Triggering Hard Termination for Session: ${activeService?.serviceId || 'NONE'}`);
        const stopBeforeDestroy = isListening
          ? speechRuntimeController.stopRecording().catch((error) => {
            logger.error({ error }, '[App] Failed to stop recording before route-exit teardown');
          })
          : Promise.resolve();

        void stopBeforeDestroy.finally(() => {
          if (routeExitVersion !== routeExitVersionRef.current) return;
          // #9: a ready engine no take has used is kept, so the next product does not load the speech model again.
          if (speechRuntimeController.keepIdleEngineAcrossPages(sessionManager.getActiveService())) return;
          void sessionManager.destroySession();
        });
      });
    }
    
    prevPathRef.current = currentPath;
  }, [isListening, location.pathname]);

  // Handle Checkout Notifications (extracted hook)
  useCheckoutNotifications();

  return (
    <div className="min-h-screen bg-background font-sans antialiased relative">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[120] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-foreground focus:shadow-lg focus:ring-2 focus:ring-signature-text"
      >
        Skip to content
      </a>
      {showTestModeBadge && (
        <div className="fixed left-3 top-3 z-[100] rounded-md border border-signature bg-signature-ground px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide text-ink shadow">
          Test Mode · Mock Auth
        </div>
      )}
      {/* STT-IDENTITY-DIAG: dev/test-only; self-gates on the debug flag (renders null otherwise). */}
      <SttIdentityBadge />
      <MeaningDownloadHandover />
      <Toaster
        position={isMobileViewport ? "top-center" : (isSessionRoute ? "bottom-right" : "top-right")}
        expand={false}
        duration={3500}
        visibleToasts={isMobileViewport || isSessionRoute ? 1 : 2}
        offset={toastOffset}
      />
      <SingleBrowserInstance>
      <ProfileBoundary pathname={location.pathname}>
       {/* Provider spans BOTH Navigation (Report Issue button) and the routed page, so the global dialog
           can read the active /practice surface the page sets. */}
       <PracticeSurfaceProvider>
       {/* #1474: page content ("Count look wrong?") opens Navigation's Share Feedback dialog through this one typed path. */}
       <FeedbackOpenerProvider>
        <RouteReadinessManager />
        <ProgressReconciler />
        <Navigation />
        <main
          id="main-content"
          data-testid="app-main"
          tabIndex={-1}
          className="relative z-10"
        >
          <ErrorBoundary>
            <Suspense fallback={<PageLoader />}>
              {/* Inside Suspense: mounts only once a lazy route chunk resolves → clears the stale-chunk
                  recovery guard on a genuinely successful post-reload boot (not a frame-count heuristic). */}
              <StaleChunkBootClear />
              {/* #1259 F08: route transitions, emitted beside the routes so no page owns — or misses —
                  the wandering a dead end produces. */}
              <JourneyRouteTelemetry />
              {/* #1545 — NO EXIT LAYER AROUND THE ROUTES (supersedes #1416's `mode="wait"` → `popLayout`).
                  Every route used to sit in `<AnimatePresence>` so the outgoing page could fade out. That kept
                  outgoing page instances alive, and presence restored them from children it had captured
                  earlier: when an exit completed, it could put back a route element from before the latest
                  navigation (the router applies location changes as React transitions). Two user-visible
                  failures on `/session` → Products → Focus Points: Escape closed the setup and it then reopened
                  from the old `?product=focus-points`, and the Practice page that had just appeared was
                  unmounted and mounted again ~250ms later — a keypress in between was lost and typed text
                  was dropped.
                  With no exit layer only the current route is mounted; the outgoing route unmounts at once, and
                  nothing gates the incoming route's mount on an exit (#1416's original failure — a suspending
                  lazy destination never mounting under `mode="wait"` — cannot recur). The keyed `motion.div`
                  keeps the route FADE-IN: a new key per pathname mounts a fresh node that animates from
                  opacity 0; a search-only change keeps the same page. */}
                <motion.div
                  key={location.pathname}
                  data-testid="route-presence-child"
                  className="w-full"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.2, ease: 'easeInOut' }}
                >
                <Routes location={location}>
                  {/* #1061: ONE canonical auth-aware page. Authenticated → redirect to /practice; anonymous
                      → render the SAME PracticePage (marketing + product choices, no session history). */}
                  <Route path="/" element={<AuthAwareRoot><PageTransition><PracticePage /></PageTransition></AuthAwareRoot>} />
                  <Route path="/pricing" element={<PageTransition><PricingPage /></PageTransition>} />
                  <Route path="/account" element={<ProtectedRoute><PageTransition><AccountPage /></PageTransition></ProtectedRoute>} />
                  {/* #1643: unguarded and outside ProfileGuard (see ProfileBoundary); the page renders its own signed-out and pending-recovery states. */}
                  <Route path={ACCOUNT_DELETION_PATH} element={<PageTransition><AccountDeletionPage /></PageTransition>} />
                  {/* The FAQ is no longer a page: it is an inline dropdown opened from the global nav
                      (see @/components/faq/FaqMenu), so it never has its own route. */}
                  <Route path="/help" element={<PageTransition><HelpPage /></PageTransition>} />
                  <Route path="/terms" element={<PageTransition><TermsPage /></PageTransition>} />
                  <Route path="/privacy" element={<PageTransition><PrivacyPage /></PageTransition>} />
                  <Route path="/design" element={<InternalRoute><PageTransition><DesignSystemPage /></PageTransition></InternalRoute>} />
                  {/* /admin/ops-status is gated in production by HTTP Basic auth at the Vercel edge
                      (middleware.js, OPS_STATUS_PASSWORD) — its sole production gate. It is intentionally
                      NOT behind InternalRoute so operators can reach it with the password without enabling
                      VITE_ENABLE_INTERNAL_ROUTES (which would also expose /design). */}
                  {/* SECURITY: `caseSensitive` so React Router (case-insensitive by default) cannot match
                      case variants like /Admin/Ops-Status. The Vercel edge Basic-auth gate (middleware.js)
                      only challenges the exact lowercase path, so without this a variant would render the
                      ops page unauthenticated once InternalRoute was removed. Exact-case access stays
                      edge-authed; variants fall through to NotFound. */}
                  <Route path="/admin/ops-status" caseSensitive element={<PageTransition><OpsStatusPage /></PageTransition>} />
                  <Route path="/auth" element={<AuthIndexRedirect to="/auth/signin" />} />
                  <Route path="/signup" element={<AuthIndexRedirect to="/auth/signup" />} />
                  <Route path="/auth/signin" element={<PageTransition><SignInPage /></PageTransition>} />
                  <Route path="/auth/signup" element={<PageTransition><AuthPage /></PageTransition>} />
                  <Route path="/auth/reset" element={<PageTransition><ResetPasswordPage /></PageTransition>} />
                  {/* PUBLIC authenticated-continuation target for magic-link returns: waits for the
                      recovered session, then runs the same post-auth rollout decision as password sign-in. */}
                  <Route path="/auth/continue" element={<PageTransition><PostAuthContinue /></PageTransition>} />
                  {/* PO 2026-11-14 payment wall: every product and saved-work route sits behind TrialServiceBoundary, which
                      mounts the page only on a fresh server entitlement answer. An expired, unpaid account sees the
                      payment page instead. /account, /account/delete and /pricing stay outside it so billing and
                      deletion remain reachable. The database enforces the same rule independently. */}
                  <Route path="/practice" element={
                    <ProtectedRoute>
                      <TrialServiceBoundary>
                        <PageTransition><PracticePage /></PageTransition>
                      </TrialServiceBoundary>
                    </ProtectedRoute>
                  } />
                  <Route path="/session" element={
                    <ProtectedRoute>
                      <TrialServiceBoundary allowTakeToFinish>
                        <TranscriptionProvider>
                          <PageTransition><SessionPage /></PageTransition>
                        </TranscriptionProvider>
                      </TrialServiceBoundary>
                    </ProtectedRoute>
                  } />
                  <Route path="/progress" element={
                    <ProtectedRoute>
                      <TrialServiceBoundary>
                        <TranscriptionProvider>
                          <PageTransition><AnalyticsPage /></PageTransition>
                        </TranscriptionProvider>
                      </TrialServiceBoundary>
                    </ProtectedRoute>
                  } />
                  <Route path="/progress/:sessionId" element={
                    <ProtectedRoute>
                      <TrialServiceBoundary>
                        <TranscriptionProvider>
                          <PageTransition><AnalyticsPage /></PageTransition>
                        </TranscriptionProvider>
                      </TrialServiceBoundary>
                    </ProtectedRoute>
                  } />
                  <Route path="/analytics" element={<LegacyProgressRedirect />} />
                  <Route path="/analytics/:sessionId" element={<LegacyProgressRedirect />} />
                  <Route path="*" element={<PageTransition><NotFoundPage /></PageTransition>} />
                </Routes>
                </motion.div>
            </Suspense>
          </ErrorBoundary>
        </main>
       </FeedbackOpenerProvider>
       </PracticeSurfaceProvider>
      </ProfileBoundary>
      </SingleBrowserInstance>
    </div>
  );
}

export default App;
