import { closeActiveAppInstance } from '@/services/appInstance';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { getRecoverableDraftForUser, saveSessionRecoveryDraft } from '@/services/sessionRecoveryDraft';
import React, { useState, useEffect, useRef, ReactNode, useMemo, useCallback, useContext, createContext } from 'react';
import { getSupabaseClient } from '../lib/supabaseClient';
import { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { ENV } from '../config/TestFlags';
import logger from '../lib/logger';
import { useSessionStore } from '@/stores/useSessionStore';
import { clearConfidencePilot } from '@/services/confidenceCheck/pilotState';
import { useReadinessStore } from '@/stores/useReadinessStore';
import { analyticsBuffer } from '@/services/AnalyticsBuffer';
import { markIdentitySettled, resetIdentitySettlement } from '@/services/transcription/modelAcquisitionTelemetry';
import { clearFeedbackDraft } from '@/services/feedbackDraft';
import { clearLoginSessions, loginStartedAtOf, setCurrentLogin } from '@/services/loginSessionLog';
import { loadPracticePrivacy } from '@/services/practicePrivacy';
import { clearLocalStorageExceptUnsettledStarts, resumeReconnectForSignedInOwner } from '@/services/recordingLease';

/**
 * AUTHENTICATION PROVIDER
 * 
 * Provides session management and authentication state.
 */

export interface AuthContextType {
  session: Session | null;
  user: User | null;
  loading: boolean;
  signOut: () => Promise<void>;
  setSession: (s: Session | null) => void;
  /**
   * True from the moment the user asks to sign out until a session exists again. Protected routes read it to
   * send a missing user to the anonymous landing (`/`) instead of the sign-in page: someone who just signed
   * out did not ask to sign in (PO 2026-09-19).
   */
  signedOutByUser?: boolean;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
  initialSession?: Session | null;
}

const isStructurallyValidSession = (session: unknown): session is Session => {
  if (!session || typeof session !== 'object') return false;
  const candidate = session as Partial<Session> & { user?: Partial<User> };
  if (!candidate.access_token || typeof candidate.access_token !== 'string') return false;
  if (!candidate.user || typeof candidate.user !== 'object') return false;
  if (!candidate.user.id || typeof candidate.user.id !== 'string') return false;
  if (!candidate.user.email || typeof candidate.user.email !== 'string') return false;
  if (candidate.access_token.split('.').length !== 3) return false;
  return true;
};

export function AuthProvider({ children, initialSession = null }: AuthProviderProps) {
  const supabase = getSupabaseClient();
  const queryClient = useQueryClient();
  const initialCheckRef = useRef(false);
  const signOutPendingRef = useRef(false);
  const identifiedAnalyticsUserRef = useRef<string | null>(null);
  /** The claims last handed to the buffer, so a same-account refresh can tell changed from unchanged. */
  const appliedClaimSignatureRef = useRef<string | null>(null);

  const getInjectedSession = useCallback(() => {
    if (initialSession) return initialSession;
    if (typeof window === 'undefined') return null;

    try {
      const url = import.meta.env.VITE_SUPABASE_URL;
      if (!url) return null;
      const projectRef = new URL(url).hostname.split('.')[0];
      const storageKey = `sb-${projectRef}-auth-token`;

      const keys = Object.keys(window.localStorage);
      logger.debug({ storageKey, url, keys }, '[AuthProvider] Sync session sync check');

      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isStructurallyValidSession(parsed)) return parsed;
        logger.warn({ storageKey }, '[AuthProvider] Ignoring malformed stored auth session');
      }
    } catch (err: unknown) {
      logger.error({ err }, '[AuthProvider] Error reading sync session');
    }
    return null;
  }, [initialSession]);

  const [sessionState, setSessionState] = useState<Session | null | undefined>(getInjectedSession);
  const sessionStateRef = useRef<Session | null | undefined>(sessionState);
  // In E2E mock mode with no real session, skip the loading state entirely.
  const isE2EMockMode = ENV.isE2E;
  const [loading, setLoading] = useState(!getInjectedSession() && !isE2EMockMode);
  /**
   * #1421 P1 `3945213770` — TELEMETRY IDENTITY STAYS QUARANTINED UNTIL AUTHENTICATION ACTUALLY ANSWERS.
   *
   * The safety timeout forces `loading` false and `sessionState` null so the UI can boot, while `getSession()`
   * may still be pending. The identity effect read that forced null as a definitively signed-out visitor: it
   * released a controlled account's queued telemetry as anonymous customer traffic, and the late session then
   * settled an account whose early events were already gone. Identity now settles only once authentication
   * answers — `getSession()` returning a session or none, a terminal error, an auth event, an explicit
   * sign-out or set session. The timeout keeps the UI moving and settles nothing.
   */
  const [signedOutByUser, setSignedOutByUser] = useState(false);
  const [identityAnswered, setIdentityAnswered] = useState(() => Boolean(getInjectedSession()) || isE2EMockMode);

  useEffect(() => {
    sessionStateRef.current = sessionState;
  }, [sessionState]);

  // Account-linked analytics identity. Identify the authenticated user to PostHog/Sentry by the
  // stable Supabase user.id ONLY — NO email or other PII (privacy-first posture; matches the v4
  // telemetry sanitizer that drops email). This gives PostHog an account-linked person so feature
  // flags can be targeted via an operator cohort on user.id; on sign-out we reset to a fresh
  // anonymous id so a shared device never inherits the prior account's identity/flags.
  // #1259 — the SERVER'S internal-tester claim, derived here so the effect below depends on a stable
  // BOOLEAN. Depending on `sessionState?.user` would re-run the identity effect whenever that object's
  // identity changed, which is a behaviour change to the identity path this fix has no business making.
  //
  // `app_metadata` is assigned SERVER-SIDE with the service role and travels inside the signed JWT, so
  // a visitor cannot set it through the normal client authentication APIs. That is a narrowing, NOT a
  // guarantee — this is client-emitted telemetry, and nothing in it is unforgeable by someone who
  // controls the browser. What it buys is that ordinary sign-up and profile editing cannot produce the
  // classification. `user_metadata` would be the wrong field and a real hazard:
  // it IS user-writable, so reading it would let anyone label their own traffic internal and vanish
  // from the customer funnel. This replaces a `VITE_*` account allowlist, which would have compiled
  // the tester account ids into the public browser bundle.
  const internalTesterClaim = (sessionState?.user as { app_metadata?: Record<string, unknown> } | undefined)
    ?.app_metadata?.internal_tester === true;
  const canaryClaim = (sessionState?.user as { app_metadata?: Record<string, unknown> } | undefined)
    ?.app_metadata?.canary === true;

  useEffect(() => {
    // NOT SETTLED WHILE AUTHENTICATION IS STILL LOADING.
    //
    // On an ordinary boot `sessionState` is undefined and `loading` is true, and the old code read that
    // as "signed out": it released every queued acquisition event anonymously, and `getSession()` then
    // resolved an authenticated user seconds later. The events the queue exists to protect were the
    // exact ones it lost. "We do not know yet" and "there is definitively nobody" are different states,
    // and only the second one settles anything.
    if (loading) return;

    const userId = sessionState?.user?.id ?? null;
    if (!userId) {
      // #1421 P1 `3945213770` — a null forced by the safety timeout is not an answer. Settle nothing, release
      // nothing and reset nothing until authentication answers; the effect re-runs when it does.
      if (!identityAnswered) return;
      // No active session. Clear a persisted PostHog identity if EITHER this mount identified someone
      // OR PostHog still carries a prior user's account-linked identity from an EARLIER visit. The
      // ref starts null on every fresh mount, but PostHog persists distinct_id across page loads — so
      // an anonymous/no-session boot on a shared device or after an expired session would otherwise
      // keep events/flags attached to the previous user. We gate on isIdentified() so a genuinely
      // fresh anonymous visitor is left untouched (no needless anonymous-id churn).
      if (identifiedAnalyticsUserRef.current || analyticsBuffer.isIdentified()) {
        // An account is LEAVING. Anything still queued was produced under it, so it must not be
        // released under the anonymous identity that replaces it.
        resetIdentitySettlement();
        // The claim belongs to the account that is leaving. Carrying it into the anonymous session
        // would classify a real visitor on a shared device as internal.
        analyticsBuffer.setInternalTesterClaim(false);
        analyticsBuffer.setCanaryClaim(false);
        analyticsBuffer.resetIdentity();
      }
      identifiedAnalyticsUserRef.current = null;
      // #1259s — a DEFINITIVELY signed-out visitor is a settled identity too. Model setup begins during
      // page initialisation, so acquisition events wait for this moment; without releasing them here a
      // signed-out visitor's events would queue forever and never be measured.
      markIdentitySettled(null);
      return;
    }
    // SAME ACCOUNT, NEW CLAIMS. `TOKEN_REFRESHED` and `USER_UPDATED` deliver fresh `app_metadata` for
    // the user already identified, and the effect reruns because the claims are dependencies — but this
    // return used to exit before either setter, so a tester or canary classification assigned or REMOVED
    // server-side stayed stale until a remount. The operations contract says a claim takes effect on the
    // next token refresh, and controlled runs were being counted as customer traffic in the meantime.
    const claimSignature = JSON.stringify([internalTesterClaim, canaryClaim]);
    if (identifiedAnalyticsUserRef.current === userId) {
      if (appliedClaimSignatureRef.current !== claimSignature) {
        analyticsBuffer.setInternalTesterClaim(internalTesterClaim);
        analyticsBuffer.setCanaryClaim(canaryClaim);
        appliedClaimSignatureRef.current = claimSignature;
      }
      return;
    }
    // ACCOUNT TRANSITION ONLY. Retiring the settlement discards the queue, which is right when account
    // A's events would otherwise land on account B — and wrong on a FIRST authentication, where the
    // queue holds this user's own boot-time load and is precisely what we are waiting to attribute.
    if (identifiedAnalyticsUserRef.current && identifiedAnalyticsUserRef.current !== userId) {
      resetIdentitySettlement();
    }
    // #1259 — the SERVER'S internal-tester claim, recorded before identify so the very first event
    // under this account is already classified.
    //
    // `app_metadata` is assigned SERVER-SIDE with the service role. A visitor cannot set it through
    // the normal client authentication APIs — a narrowing, not a guarantee, since this is
    // client-emitted telemetry. `user_metadata` would be the wrong field and a real
    // hazard: it IS user-writable, so reading it would let anyone label their own traffic internal and
    // vanish from the customer funnel. This replaces a `VITE_*` account allowlist, which would have
    // compiled the tester account ids into the public browser bundle.
    analyticsBuffer.setInternalTesterClaim(internalTesterClaim);
    analyticsBuffer.setCanaryClaim(canaryClaim);
    appliedClaimSignatureRef.current = claimSignature;
    analyticsBuffer.identify(userId); // user.id only — no email/PII to PostHog
    identifiedAnalyticsUserRef.current = userId;
    // IDENTIFY FIRST, THEN RELEASE. Flushing before identify would attribute a returning user's cold
    // load to anonymous traffic while their warm load landed under their own identity, so the two could
    // never be compared — the exact question this telemetry exists to answer. The account is named, so
    // the queue's own epoch check can retire events that were waiting for a DIFFERENT one — a check a
    // remount cannot forget, unlike the ref above.
    markIdentitySettled(userId);
  }, [sessionState?.user?.id, loading, identityAnswered, internalTesterClaim, canaryClaim]);

  useEffect(() => {
    const injectedSession = getInjectedSession();

    if (!supabase) {
      logger.error('[AuthProvider] Supabase client is not available.');
      setLoading(false);
      // No client means no authentication can ever arrive: that is a definitive answer.
      setIdentityAnswered(true);
      return;
    }

    const initAuth = async () => {
      if (initialCheckRef.current) return;
      initialCheckRef.current = true;

      const initStartTime = Date.now();
      try {
        // If we already have a session (from initialSession or sync), skip fetch
        if (initialSession || injectedSession) {
          setLoading(false);
          setIdentityAnswered(true);
          return;
        }

        const { data: { session }, error } = await supabase.auth.getSession();
        const duration = Date.now() - initStartTime;

        if (error) {
          logger.error({ error: error.message, durationMs: duration }, '[AuthProvider] getSession fallback failed');
        } else if (session && !signOutPendingRef.current) {
          logger.info({ userId: session.user.id, durationMs: duration }, '[AuthProvider] getSession fallback resolved');
          sessionStateRef.current = session;
          setSessionState(session);
        }
      } catch (err: unknown) {
        logger.error({ err }, '[AuthProvider] AUTH FATAL: Could not resolve session');
      } finally {
        setLoading(false);
        // `getSession()` has answered: a session, none, or a terminal error. Only now may a null settle.
        setIdentityAnswered(true);
      }
    };

    void initAuth();

    const AUTH_TIMEOUT = (import.meta.env.VITE_AUTH_TIMEOUT ? parseInt(import.meta.env.VITE_AUTH_TIMEOUT) : (import.meta.env.MODE === 'test' ? 8000 : 3000));

    const timeoutId = setTimeout(() => {
      setLoading(currentLoading => {
        if (currentLoading) {
          logger.warn({ timeout: AUTH_TIMEOUT }, '[AuthProvider] Safety timeout reached, forcing boot');
          setSessionState(prev => {
            const next = prev === undefined ? null : prev;
            sessionStateRef.current = next;
            return next;
          });
          return false;
        }
        return currentLoading;
      });
    }, AUTH_TIMEOUT);

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, newSession) => {
        // The release/auth calls can still be in flight while the old token refresh completes.
        // That event must not remount an authenticated app after its local data was cleared.
        if (newSession && signOutPendingRef.current && event !== 'PASSWORD_RECOVERY') return;
        const timestamp = new Date().toISOString();
        const assignSession = (nextSession: Session | null) => {
          // #1416 — ERASE THE FEEDBACK DRAFT WHERE THE DIALOG CANNOT.
          //
          // `Navigation` renders Share Feedback only while a session exists, so SIGNED_OUT — an
          // explicit sign-out, a revoked session, or a failed refresh — unmounts the dialog in the
          // same render that clears the session. No effect inside it can ever observe that
          // transition, which left one account's free-form text in this tab's sessionStorage for up
          // to 24 hours. Refusing to restore a mismatched owner stops the next account from READING
          // it; only this stops it from being KEPT.
          //
          // This runs on any change of signed-in identity, not just sign-out, because switching
          // accounts in one tab is the same exposure with a shorter gap.
          //
          // A KNOWN prior identity is required. Hydrating a session on page load goes null -> A,
          // which is not an identity change and must not discard the draft A left before reloading;
          // that is the whole reason the draft outlives the page.
          const priorUserId = sessionStateRef.current?.user?.id ?? null;
          const nextUserId = nextSession?.user?.id ?? null;
          if (priorUserId !== null && priorUserId !== nextUserId) {
            clearFeedbackDraft();
            // Share feedback's session list belongs to one login: retired with the draft (FEEDBACK_SESSION_SELECTOR_SPEC §5.1).
            clearLoginSessions();
            // #1258 PR 4 (Browser PM 6050746477): the single-session cache (`['session', id]`, five-minute staleTime) is
            // not keyed by user, so the next account must not inherit the previous account's rows. Explicit sign-out
            // clears the whole cache; an identity change through an auth event clears these rows here.
            queryClient.removeQueries({ queryKey: ['session'] });
          }
          // Confidence check pilot: its answers are page memory for ONE signed-in owner; any sign-out or owner change
          // (from any route — the session page may not be mounted) drops them.
          if (priorUserId !== nextUserId && priorUserId !== null) clearConfidencePilot();
          setCurrentLogin(nextUserId, loginStartedAtOf(nextSession));
          resumeReconnectForSignedInOwner(); // J7.c: a reconnect seen before this owner was known settles its leases now
          sessionStateRef.current = nextSession;
          setSessionState(nextSession);
          // An auth event is an answer from authentication itself.
          setIdentityAnswered(true);
        };

        if (event === 'INITIAL_SESSION' && !newSession && (initialSession || sessionStateRef.current)) {
          logger.debug('[AuthProvider] Ignoring INITIAL_SESSION(null) because a session is already present');
          return;
        }

        logger.info({
          event,
          userId: newSession?.user?.id,
          expiresAt: newSession?.expires_at,
          timestamp
        }, `[Supabase Auth] 🔐 Auth event: ${event}`);

        switch (event) {
          case 'SIGNED_OUT':
            logger.info({ timestamp }, '[AuthProvider] User signed out or refresh failed, clearing state');
            assignSession(null);
            setLoading(false);
            break;
          case 'TOKEN_REFRESHED':
            logger.info({ expiresAt: newSession?.expires_at, timestamp }, '[AuthProvider] Token successfully refreshed');
            assignSession(newSession);
            break;
          case 'USER_UPDATED':
            logger.info({ userId: newSession?.user?.id }, '[AuthProvider] User metadata updated');
            assignSession(newSession);
            break;
          case 'PASSWORD_RECOVERY':
            // The user arrived via a password-reset email link. With `detectSessionInUrl: true`
            // the client consumes the recovery token from the URL and fires this event during app
            // boot — BEFORE the lazy-loaded /auth/reset page mounts — and then clears the hash. So
            // record a durable, single-use marker that ResetPasswordPage can read to authorize the
            // set-new-password form even after the token is gone and the event has already fired.
            // A normal signed-in user never triggers PASSWORD_RECOVERY, so this stays reset-only.
            try { sessionStorage.setItem('ss_password_recovery', '1'); } catch { /* sessionStorage may be unavailable */ }
            assignSession(newSession);
            setLoading(false);
            break;
          case 'SIGNED_IN':
            logger.info({ userId: newSession?.user?.id }, '[AuthProvider] User signed in');
            assignSession(newSession);
            setLoading(false);
            break;
          case 'INITIAL_SESSION':
            assignSession(newSession);
            setLoading(false);
            break;
        }
      }
    );

    return () => {
      clearTimeout(timeoutId);
      subscription?.unsubscribe();
    };
  }, [initialSession, supabase, queryClient, getInjectedSession]);

  // Signal Auth Readiness (Top-level Hook)
  useEffect(() => {
    // Fast-path: In E2E mock mode with no real session, signal auth readiness immediately.
    // The Core Probe validates infrastructure only — it does not require a real Supabase session.
    if (ENV.isE2E && !sessionState) {
      useReadinessStore.getState().setReady('auth');
      logger.info('[AuthProvider] ✅ Auth Ready Signal (E2E Mock Mode — no session required)');
      return;
    }

    if (!loading) {
      useReadinessStore.getState().setReady('auth');
      logger.info({ userId: sessionState?.user?.id }, '[AuthProvider] ✅ Auth Ready Signal');
    }
  }, [loading, sessionState]);

  const signOut = useCallback(async () => {
    if (signOutPendingRef.current) return;
    signOutPendingRef.current = true;
    // Set BEFORE anything is cleared: every render in the sign-out window must already know where a
    // protected route should send the now-anonymous user.
    setSignedOutByUser(true);
    const signingOutSession = sessionStateRef.current;
    const owner = signingOutSession?.user?.id;
    // Capture the same content-free, owner-bound interruption as a page close, while the
    // recording store is still intact. Never retain another account's or ownerless draft.
    let recovery: ReturnType<typeof getRecoverableDraftForUser> = null;
    try {
      if (owner) speechRuntimeController.persistActiveRecoveryDraft();
      recovery = getRecoverableDraftForUser(owner);
    } catch (error) {
      logger.warn({ error }, '[AuthProvider] Could not preserve interrupted recording state on sign-out');
    }

    let pendingAuthKey: string | undefined;
    try {
      const configuredUrl = import.meta.env.VITE_SUPABASE_URL;
      if (configuredUrl) pendingAuthKey = `sb-${new URL(configuredUrl).hostname.split('.')[0]}-auth-token`;
    } catch { /* invalid test configuration has no auth storage key */ }
    // Pin the current bearer on this one RPC before wiping auth storage. The Supabase
    // builder is lazy, so starting it without the explicit header can send the anon key.
    const token = signingOutSession?.access_token;
    // Read this convenience claim only to identify the old local login, never to authorize a request.
    const sessionIdOf = (bearer: string): string | null => {
      try {
        const payload = bearer.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const id: unknown = JSON.parse(atob(payload)).session_id;
        return typeof id === 'string' && id ? id : null;
      } catch { return null; }
    };
    const oldSessionId = token ? sessionIdOf(token) : null;
    const clearCapturedLogin = () => {
      if (!pendingAuthKey || !token) return;
      try {
        const stored = window.localStorage.getItem(pendingAuthKey);
        if (stored === null) return;
        const storedToken: unknown = JSON.parse(stored)?.access_token;
        if (typeof storedToken !== 'string') return;
        if (storedToken === token || (oldSessionId !== null && sessionIdOf(storedToken) === oldSessionId)) {
          window.localStorage.removeItem(pendingAuthKey);
        }
      } catch { /* never remove a login we couldn't identify */ }
    };
    const release = token ? closeActiveAppInstance(async (operation, instance) => {
      const { data, error } = await supabase.rpc(operation, { p_instance_id: instance })
        .setHeader('Authorization', `Bearer ${token}`);
      return { data, error };
    }) : Promise.resolve();
    setCurrentLogin(null, null);
    sessionStateRef.current = null;
    setSessionState(null);
    setIdentityAnswered(true);
    queryClient.clear();
    useSessionStore.getState().resetSession();
    clearConfidencePilot();
    // Clear private app state immediately, but leave the SDK’s sign-out-complete marker
    // present until the old claim has had its chance to close and that login is revoked.
    clearLocalStorageExceptUnsettledStarts(pendingAuthKey);
    if (recovery) saveSessionRecoveryDraft(recovery);
    try { window.sessionStorage.clear(); } catch { /* storage may be unavailable */ }

    try {
      await release;
      if (token) {
        // Revoke only the captured login, not whatever login the SDK sees after the wait.
        const { error } = await supabase.auth.admin.signOut(token, 'local');
        if (error) logger.error({ err: error }, '[AuthProvider] Error revoking the current login');
      }
      if (!token || !pendingAuthKey) {
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        if (error) logger.error({ err: error }, '[AuthProvider] Error during signOut');
      }
    } catch (err: unknown) {
      logger.error({ err }, '[AuthProvider] Error during signOut');
    } finally {
      clearCapturedLogin();
      signOutPendingRef.current = false;
    }
  }, [supabase, queryClient]);

  // A session existing again (sign-in, magic-link return) ends the signed-out state.
  useEffect(() => {
    if (sessionState?.user) setSignedOutByUser(false);
  }, [sessionState]);

  // #1835: the practice privacy choices always follow the signed-in owner. A different owner (or sign-out) drops them
  // to off at once, before that owner's own row is read, so no transcript text or coaching request rides on another
  // account's choice.
  const privacyOwnerId = sessionState?.user?.id ?? null;
  useEffect(() => {
    void loadPracticePrivacy(privacyOwnerId);
  }, [privacyOwnerId]);

  const value = useMemo((): AuthContextType => ({
    session: sessionState ?? null,
    user: sessionState?.user ?? null,
    loading,
    signOut,
    setSession: (s: Session | null) => {
      // Same rule as the auth-event path: a changed known identity retires the feedback draft.
      const priorUserId = sessionStateRef.current?.user?.id ?? null;
      if (priorUserId !== null && priorUserId !== (s?.user?.id ?? null)) {
        clearFeedbackDraft();
        clearLoginSessions();
        queryClient.removeQueries({ queryKey: ['session'] }); // same rule as the auth-event path (#1258 PR 4)
      }
      setCurrentLogin(s?.user?.id ?? null, loginStartedAtOf(s));
      resumeReconnectForSignedInOwner(); // J7.c: a reconnect seen before this owner was known settles its leases now
      sessionStateRef.current = s;
      setSessionState(s);
      setIdentityAnswered(true);
    },
    signedOutByUser,
  }), [sessionState, loading, signOut, signedOutByUser, queryClient]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuthProvider = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuthProvider must be used within an AuthProvider');
  }
  return context;
};
