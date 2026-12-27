import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { accountDeletionToken, consumeAccountDeletionToken } from '@/services/accountDeletionVerification';
import { accountDeletionAttempts } from '@/services/accountDeletionAttempts';
import { accountDeletionStatus, type AccountDeletionStatus } from '@/services/accountDeletionStatus';
import { Button } from '@/components/ui/button';
import { AccountCompletionStatusNotice } from '@/components/account/AccountCompletionStatusNotice';
import { completionCapabilities, type AccountCompletionStatus } from '@/services/accountCompletionStatus';
import { readCompletionStatus, requestExecutionReadiness, secureStatusCapability } from '@/services/accountCompletionClient';
import { createCompletionTransport } from '@/services/accountCompletionTransport';
import { accountCompletionSubmitted, createAccountCompletionExecution, type CompletionExecutionState } from '@/services/accountCompletionExecution';
import { deletionConfirmationHandoff, type DeletionConfirmation } from '@/services/accountDeletionConfirmation';

type CompletionReadiness = (ownerId: string, requestId: string) => boolean;

const CONFIRMATION_MESSAGES: Readonly<Record<DeletionConfirmation, string>> = Object.freeze({
  deleted: 'Your account has been deleted.',
  deleted_notice: 'Your account has been deleted. Your trial email is retained to prevent repeat trials. Historical billing and support records may remain.',
  deleted_cleanup_unverified: 'Your account was deleted, but complete cleanup could not be verified. Please contact support.',
});

const UNAVAILABLE_MESSAGE = "Account deletion isn't available yet. Your account has not been changed.";

interface DeletionResponse {
  outcome?: 'email_requested' | 'unavailable' | 'deleted' | 'refused' | 'incomplete' | 'verification_pending';
  accountDeleted?: boolean | null;
  billingClosed?: boolean;
  customerDeleted?: boolean;
}

function closureResponse(value: unknown, action: 'request' | 'confirm'): DeletionResponse | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  // Deletion cannot finish for this account right now (the server writes nothing): a business state, never an error.
  if (row.outcome === 'unavailable') return row.accountDeleted === false ? { outcome: 'unavailable', accountDeleted: false } : null;
  if (action === 'request') return row.outcome === 'email_requested' ? { outcome: 'email_requested' } : null;
  if (!['deleted', 'refused', 'incomplete', 'verification_pending'].includes(String(row.outcome))
    || (row.accountDeleted !== null && typeof row.accountDeleted !== 'boolean') || typeof row.billingClosed !== 'boolean'
    || typeof row.customerDeleted !== 'boolean') return null;
  if (row.outcome === 'deleted' && (row.accountDeleted !== true || row.billingClosed !== true)) return null;
  if ((row.accountDeleted === null) !== (row.outcome === 'verification_pending')) return null;
  // The backend cannot reach customer/Auth deletion before billing is closed,
  // and verification refusal occurs before any destructive stage.
  if ((row.outcome === 'refused' && (row.accountDeleted !== false || row.billingClosed !== false || row.customerDeleted !== false))
    || ((row.accountDeleted !== false || row.customerDeleted === true) && row.billingClosed !== true)) return null;
  return row as unknown as DeletionResponse;
}

/**
 * `completionReadiness` overrides the server decision in tests only. In the app the page offers the effect only on the
 * server's owner- and request-bound readiness decision (`completion_readiness`, J1.f/J7.d step 6), held per
 * {owner, request} until its short deadline. The generic status reason, the legacy flag and a secured capability never
 * grant it, and the executor re-checks everything independently.
 */
export default function AccountDeletionPage({ completionReadiness }:
  { completionReadiness?: CompletionReadiness } = {}) {
  const { user, loading, signOut } = useAuthProvider();
  const token = accountDeletionToken();
  const [acknowledgement, setAcknowledgement] = useState<{ ownerId: string; checked: boolean } | null>(null);
  const [email, setEmail] = useState<{ ownerId: string; busy: boolean; message: string | null } | null>(null);
  /** The owner for whom the server answered that deletion is not available yet; no request or confirmation control is offered. */
  const [unavailableOwner, setUnavailableOwner] = useState<string | null>(null);
  // A verified deletion signs out, and the one-instance wrapper then remounts this page (see
  // accountDeletionConfirmation.ts). The remounted page reads the handed-off confirmation while rendering. It carries no
  // owner (`ownerId: ''` never equals a signed-in id), so `currentCompletion` shows it only while signed out.
  const [completion, setCompletion] = useState<{ ownerId: string; message: string } | null>(() => {
    const handedOff = deletionConfirmationHandoff.peek();
    return handedOff ? { ownerId: '', message: CONFIRMATION_MESSAGES[handedOff] } : null;
  });
  // Unmounting ends the handoff: leaving the page, a new sign-in's remount, or the sign-out remount itself (which runs
  // after the replacement page has already read it while rendering).
  useEffect(() => () => deletionConfirmationHandoff.clear(), []);
  const [status, setStatus] = useState<{ ownerId: string; value: AccountDeletionStatus | null; busy: boolean } | null>(null);
  const statusGeneration = useRef(0);
  const statusDeadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentStatus = status?.ownerId === user?.id ? status : null;
  const statusOwnerId = user?.id;
  const attempt = useSyncExternalStore(accountDeletionAttempts.subscribe,
    () => accountDeletionAttempts.snapshot(user?.id ?? null));
  const currentEmail = email?.ownerId === user?.id ? email : null;
  const currentCompletion = completion && (!user || completion.ownerId === user.id) ? completion : null;
  const confirmed = !!user && acknowledgement?.ownerId === user.id && acknowledgement.checked;
  const busy = !!currentEmail?.busy || attempt.phase === 'pending';
  const completed = !!currentCompletion || attempt.phase === 'completed';
  const confirmationBlocked = !!user && (attempt.phase === 'pending' || attempt.phase === 'reconciliation'
    || !currentStatus || currentStatus.busy || currentStatus.value?.outcome !== 'not_pending');
  const message = currentCompletion?.message
    ?? (currentStatus?.value?.outcome === 'pending' ? null
      : attempt.phase === 'ready' && currentEmail ? currentEmail.message : attempt.message);
  const inFlight = useRef(false);
  const operationEpoch = useRef(0);
  /**
   * #1643 completion status (inactive route; default-off answers unavailable). The pending request and its owner are
   * retained across sign-out so the capability-only read still works after the account's sign-in is gone; a different
   * owner signing in clears the capability and anything shown for the previous one. Every awaited result is fenced by
   * `completionGeneration`, and only `{owner, request}`-matching results render.
   */
  const completionTransport = useMemo(() => createCompletionTransport(import.meta.env.VITE_SUPABASE_URL), []);
  const completionGeneration = useRef(0);
  const [retained, setRetained] = useState<{ ownerId: string; requestId: string } | null>(null);
  const [completionView, setCompletionView] = useState<
    { ownerId: string; requestId: string; value: AccountCompletionStatus } | null>(null);
  const retainedOwner = useRef<string | null>(null);
  const [serverReady, setServerReady] = useState<{ ownerId: string; requestId: string; expiresAt: number } | null>(null);
  const serverReadyRef = useRef(serverReady);
  serverReadyRef.current = serverReady;
  const readinessFlight = useRef(false);
  const serverReadiness = useCallback<CompletionReadiness>((ownerId, requestId) => {
    const held = serverReadyRef.current;
    return !!held && held.ownerId === ownerId && held.requestId === requestId && Date.now() < held.expiresAt;
  }, []);
  const readinessRef = useRef<CompletionReadiness>(completionReadiness ?? serverReadiness);
  readinessRef.current = completionReadiness ?? serverReadiness;
  const clearServerReady = useCallback(() => { serverReadyRef.current = null; setServerReady(null); }, []);
  const ownerAndRequest = useRef<{ ownerId: string | null; requestId: string | null; loading: boolean }>(
    { ownerId: null, requestId: null, loading: true });
  ownerAndRequest.current = { ownerId: user?.id ?? null,
    requestId: currentStatus?.value?.outcome === 'pending' ? currentStatus.value.requestId : null, loading };
  const executionState = useRef<CompletionExecutionState | null>(null);
  const executionFlight = useRef(false);
  // J1.f: an interrupted save that can never settle (for example, the trial ended before Stop) holds up deletion.
  const discardFlight = useRef(false);
  const [discard, setDiscard] = useState<{ ownerId: string; busy: boolean; message: string | null } | null>(null);
  const [executionConfirmation, setExecutionConfirmation] = useState<{ ownerId: string; requestId: string; checked: boolean } | null>(null);
  const [executionAttempt, setExecutionAttempt] = useState<{ ownerId: string; requestId: string; phase: 'submitting' | 'unknown' | 'pending' } | null>(null);
  const readiness = useCallback((ownerId: string, requestId: string) => {
    try { return readinessRef.current(ownerId, requestId) === true; } catch { return false; }
  }, []);
  const executeCompletion = useMemo(() => createAccountCompletionExecution({
    supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
    current: () => {
      const snapshot = executionState.current, current = ownerAndRequest.current;
      if (!snapshot || current.loading || current.ownerId !== snapshot.ownerId || current.requestId !== snapshot.requestId) return null;
      return { ...snapshot, generation: completionGeneration.current,
        backendReady: readiness(snapshot.ownerId, snapshot.requestId),
        statusSecured: completionCapabilities.get(snapshot.ownerId, snapshot.requestId, Date.now())?.acknowledged === true };
    },
  }), [readiness]);
  useLayoutEffect(() => {
    if (!user?.id) return; // Signed out (possibly because the account was deleted): keep the retained capability.
    if (retainedOwner.current !== null && retainedOwner.current !== user.id) {
      clearServerReady();
      completionCapabilities.clear();
      completionGeneration.current += 1;
      setRetained(null);
      setCompletionView(null);
    }
    retainedOwner.current = user.id;
  }, [user?.id, clearServerReady]);

  const readCompletion = useCallback(async (ownerId: string, requestId: string, generation: number) => {
    if (!completionTransport) return;
    const value = await readCompletionStatus(completionTransport, ownerId, requestId, Date.now);
    if (completionGeneration.current !== generation) return;
    // unavailable (incl. default-off/timeout) keeps today's pending display: never a completion inference.
    if (value.outcome !== 'pending' || value.reason !== 'ready') clearServerReady();
    setCompletionView(value.outcome === 'unavailable' ? null : { ownerId, requestId, value });
  }, [completionTransport, clearServerReady]);

  const loadCompletion = useCallback(async (ownerId: string, requestId: string, ownerJwt: string) => {
    const generation = ++completionGeneration.current;
    setRetained({ ownerId, requestId });
    if (!completionTransport) {
      setCompletionView(null);
      return;
    }
    const secured = await secureStatusCapability(completionTransport, ownerId, requestId, ownerJwt, Date.now);
    if (completionGeneration.current !== generation) return;
    if (!secured) {
      setCompletionView(null);
      return;
    }
    await readCompletion(ownerId, requestId, generation);
  }, [completionTransport, readCompletion]);

  const dropCompletion = useCallback(() => {
    clearServerReady();
    completionGeneration.current += 1;
    setRetained(null);
    setCompletionView(null);
  }, [clearServerReady]);

  /** Capability-only re-read for the retained request; never issues or acknowledges (no owner JWT is used). */
  // The signed-out recovery display follows the capability deadline by itself: one timer at `expiresAt` re-renders,
  // and `get` then clears the expired holding. Re-armed whenever the retained request or shown state changes.
  const [, setExpiryTick] = useState(0);
  useEffect(() => {
    if (!retained) return undefined;
    const held = completionCapabilities.get(retained.ownerId, retained.requestId, Date.now());
    if (!held) return undefined;
    const timer = setTimeout(() => setExpiryTick((n) => n + 1), Math.max(0, held.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [retained, completionView, user?.id]);

  const refreshCompletion = useCallback(() => {
    if (!retained) return;
    void readCompletion(retained.ownerId, retained.requestId, ++completionGeneration.current);
  }, [retained, readCompletion]);
  useLayoutEffect(() => {
    operationEpoch.current += 1;
    statusGeneration.current += 1;
    setAcknowledgement(null);
    setExecutionConfirmation(null);
    executionState.current = null;
    setExecutionAttempt(previous => previous?.phase === 'submitting' ? { ...previous, phase: 'unknown' } : previous);
    setEmail(null);
    return () => {
      operationEpoch.current += 1;
      statusGeneration.current += 1;
      if (statusDeadline.current) clearTimeout(statusDeadline.current);
    };
  }, [user?.id]);

  // Only the owner's own confirmed, pending deletion can discard, and never a take that is still recording: the server
  // checks both. The take is recorded as discarded, not saved, and can never be saved afterwards.
  const discardUnsaved = async () => {
    if (!user || discardFlight.current) return;
    const ownerId = user.id;
    discardFlight.current = true;
    setDiscard({ ownerId, busy: true, message: null });
    let message: string | null = 'The unsaved recording could not be discarded. Check deletion status, then try again.';
    try {
      const client = getSupabaseClient();
      const { data, error } = client ? await client.rpc('discard_unsaved_recordings_for_closure_v1') : { data: null, error: true };
      const reply = !error && data && typeof data === 'object' ? data as { outcome?: unknown; reason?: unknown } : null;
      if (reply?.outcome === 'discarded_not_saved') message = null;
      else if (reply?.reason === 'recording_live') message = 'A recording is still in progress on another tab or device. Stop it, then try again.';
    } catch { /* the bounded message above stands */ } finally {
      discardFlight.current = false;
    }
    setDiscard(current => current?.ownerId === ownerId ? { ownerId, busy: false, message } : current);
    if (message === null) refreshCompletion();
  };

  const completePending = async () => {
    const current = ownerAndRequest.current;
    if (executionFlight.current || !current.ownerId || !current.requestId || current.loading
      || executionConfirmation?.ownerId !== current.ownerId || executionConfirmation.requestId !== current.requestId
      || executionConfirmation.checked !== true || !readiness(current.ownerId, current.requestId)
      || completionCapabilities.get(current.ownerId, current.requestId, Date.now())?.acknowledged !== true
      || accountCompletionSubmitted(current.ownerId, current.requestId)) return;
    const { ownerId, requestId } = current;
    const epoch = operationEpoch.current;
    executionFlight.current = true;
    completionGeneration.current += 1;
    setCompletionView(null);
    setExecutionConfirmation(null);
    setExecutionAttempt({ ownerId, requestId, phase: 'submitting' });
    let authDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const client = getSupabaseClient();
      const auth = await Promise.race([client?.auth.getSession(), new Promise<never>((_, reject) => {
        authDeadline = setTimeout(() => reject(new Error('Owner verification timed out')), 10_000);
      })]);
      clearTimeout(authDeadline);
      if (operationEpoch.current !== epoch || ownerAndRequest.current.ownerId !== ownerId
        || ownerAndRequest.current.requestId !== requestId) return;
      if (!auth || auth.error || auth.data.session?.user.id !== ownerId || !auth.data.session.access_token) {
        setExecutionAttempt({ ownerId, requestId, phase: 'unknown' });
        return;
      }
      executionState.current = { ownerId, requestId, bearer: auth.data.session.access_token,
        generation: completionGeneration.current, statusSecured: true };
      // The readiness port and status capability are checked again inside the transport,
      // after this Auth await and immediately before the one effect dispatch.
      const result = await executeCompletion({ ownerId, requestId, confirmIrreversible: true });
      if (operationEpoch.current !== epoch || ownerAndRequest.current.ownerId !== ownerId
        || ownerAndRequest.current.requestId !== requestId) return;
      if (result.outcome === 'completed') {
        setCompletionView({ ownerId, requestId, value: result });
        setCompletion({ ownerId, message: CONFIRMATION_MESSAGES.deleted });
        setExecutionAttempt(null);
        deletionConfirmationHandoff.set('deleted');
        try { await signOut(); } catch { /* retain the verified result and status recovery capability */ }
      } else {
        setExecutionAttempt({ ownerId, requestId, phase: result.outcome === 'pending' ? 'pending' : 'unknown' });
      }
    } catch {
      if (operationEpoch.current === epoch && ownerAndRequest.current.ownerId === ownerId) {
        setExecutionAttempt({ ownerId, requestId, phase: 'unknown' });
      }
    } finally {
      clearTimeout(authDeadline); executionFlight.current = false;
      clearServerReady(); // a readiness decision is single-use: any further effect needs a fresh one
    }
  };

  const refreshStatus = useCallback(async () => {
    if (!statusOwnerId || loading) return;
    const ownerId = statusOwnerId;
    const generation = ++statusGeneration.current;
    if (statusDeadline.current) clearTimeout(statusDeadline.current);
    setStatus({ ownerId, value: null, busy: true });
    // A deadline fences the read's result; it never authorizes a confirmation retry.
    const timer = setTimeout(() => {
      if (statusGeneration.current !== generation) return;
      statusGeneration.current += 1;
      setStatus({ ownerId, value: null, busy: false });
      dropCompletion(); // an unverifiable read invalidates completion work too (Sam RETURN 1792558323)
    }, 15_000);
    statusDeadline.current = timer;
    try {
      const client = getSupabaseClient();
      if (!client) throw new Error('Unavailable');
      const { data: auth, error: authError } = await client.auth.getSession();
      if (statusGeneration.current !== generation) return;
      if (authError || auth.session?.user.id !== ownerId || !auth.session.access_token) throw new Error('Owner changed');
      // Pin the bearer to this owner, rather than resolving another account's token
      // asynchronously after an account switch. The server still authenticates it.
      const { data, error } = await client.functions.invoke('account-closure', {
        body: { action: 'status' }, headers: { Authorization: `Bearer ${auth.session.access_token}` },
      });
      if (statusGeneration.current !== generation) return;
      let value = error ? null : accountDeletionStatus(data);
      if (value?.outcome === 'pending' && !accountDeletionAttempts.observePending(ownerId, value.requestId)) value = null;
      setStatus({ ownerId, value, busy: false });
      // Completion status only for the pending request this owner-checked read just confirmed; anything else (not
      // pending, a different request, an unverifiable read) drops what was shown so no stale state survives.
      if (value?.outcome === 'pending') void loadCompletion(ownerId, value.requestId, auth.session.access_token);
      else dropCompletion();
    } catch {
      // Thrown legacy/Auth errors are unverifiable reads too; only the current generation may act on them.
      if (statusGeneration.current === generation) {
        setStatus({ ownerId, value: null, busy: false });
        dropCompletion();
      }
    } finally { clearTimeout(timer); }
  }, [statusOwnerId, loading, loadCompletion, dropCompletion]);

  useEffect(() => {
    void refreshStatus();
    return () => { statusGeneration.current += 1; };
  }, [refreshStatus]);

  const submit = async (action: 'request' | 'confirm') => {
    if (inFlight.current || !user || confirmationBlocked || accountDeletionAttempts.snapshot(user.id).phase !== 'ready'
      || (action === 'confirm' && (!token || !confirmed))) return;
    const ownerId = user.id;
    let confirmationId: symbol | null = null;
    if (action === 'confirm') {
      if (!token || !consumeAccountDeletionToken(token)) return;
      confirmationId = accountDeletionAttempts.begin(ownerId);
      if (!confirmationId) return;
      setAcknowledgement(null);
    }
    const submittingEpoch = ++operationEpoch.current;
    inFlight.current = true;
    setEmail(action === 'request' ? { ownerId, busy: true, message: null } : null);
    try {
      const client = getSupabaseClient();
      if (!client) throw new Error('Unavailable');
      const { data, error } = await client.functions.invoke('account-closure', {
        body: action === 'request' ? { action } : { action, token, confirmIrreversible: true },
      });
      let result = closureResponse(data, action);
      if (!result && error && typeof error === 'object' && 'context' in error
        && error.context instanceof Response) {
        try { result = closureResponse(await error.context.json(), action); } catch { /* bounded fallback below */ }
      }
      if (action === 'request') {
        if (operationEpoch.current !== submittingEpoch) return;
        if (result?.outcome === 'unavailable') { setEmail(null); setUnavailableOwner(ownerId); return; }
        if (error || result?.outcome !== 'email_requested') throw new Error('Email unavailable');
        setEmail({ ownerId, busy: false, message: 'Check your account email. The verification link expires after 15 minutes. Opening it does not delete your account.' });
        return;
      }
      // Confirmation is never automatically replayed, including an uncertain network result.
      if (operationEpoch.current !== submittingEpoch) throw new Error('Confirmation operation is no longer active');
      const pending = !error ? accountDeletionStatus(data) : null;
      if (pending?.outcome === 'pending' && confirmationId) {
        // Invalidate any status read started before confirmation committed.
        statusGeneration.current += 1;
        setStatus({ ownerId, value: pending, busy: false });
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'reconciliation',
          message: 'Your deletion request is pending. Your account has not been deleted. Previously accepted work must settle before deletion can proceed.' });
        if (!accountDeletionAttempts.observePending(ownerId, pending.requestId)) setStatus({ ownerId, value: null, busy: false });
        return;
      }
      if (!result) throw new Error('Deletion result unverified');
      if (!confirmationId) throw new Error('Missing confirmation operation');
      if (result.outcome === 'unavailable') {
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'ready', message: UNAVAILABLE_MESSAGE });
        setUnavailableOwner(ownerId);
        return;
      }
      if (result.accountDeleted === null) {
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'reconciliation',
          message: 'Account deletion could not be verified. It may already have happened. Do not request another link or retry deletion; use Share Feedback for reconciliation.' });
      } else if (result.accountDeleted) {
        const confirmation: DeletionConfirmation = result.outcome === 'deleted' ? 'deleted_notice' : 'deleted_cleanup_unverified';
        const completionMessage = CONFIRMATION_MESSAGES[confirmation];
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'completed', message: completionMessage });
        setCompletion({ ownerId, message: completionMessage });
        deletionConfirmationHandoff.set(confirmation);
        try { await signOut(); } catch { /* deletion already happened; preserve the factual result */ }
      } else if (result.outcome === 'refused') {
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'ready',
          message: 'Verification was refused or expired. Request a new emailed link while signed in to the correct account.' });
      } else {
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'ready', message: result.billingClosed
          ? 'Billing is closed, but your account has not been deleted. Request a new verification link after one minute or use Share Feedback.'
          : 'Your account has not been deleted. Billing cancellation could not be confirmed. Request a new verification link after one minute or use Share Feedback.' });
      }
    } catch {
      if (action === 'request' && operationEpoch.current !== submittingEpoch) return;
      if (action === 'confirm' && confirmationId) {
        accountDeletionAttempts.finish(ownerId, confirmationId, { phase: 'reconciliation',
          message: 'We could not verify the deletion result. Do not assume your account or billing was changed. Please use Share Feedback before retrying.' });
      } else {
        setEmail({ ownerId, busy: false, message: 'We could not send a verification link. Please try again later or use Share Feedback.' });
      }
    } finally {
      inFlight.current = false;
      setEmail((current) => current?.ownerId === ownerId ? { ...current, busy: false } : current);
    }
  };

  // Render gate: a completion result shows only for the retained owner and request, and (while signed in) only for the
  // owner whose pending request the legacy read currently confirms.
  const signedInMatch = !user || (currentStatus?.value?.outcome === 'pending'
    && currentStatus.value.requestId === retained?.requestId && user.id === retained.ownerId);
  const shownCompletion = completionView && retained && signedInMatch
    && completionView.ownerId === retained.ownerId && completionView.requestId === retained.requestId
    ? completionView.value : null;
  // Signed-out recovery exists only with a retained, acknowledged, unexpired capability.
  const recoverable = !!retained && !!completionCapabilities.get(retained.ownerId, retained.requestId, Date.now())?.acknowledged;
  const matchingExecution = retained && executionAttempt?.ownerId === retained.ownerId
    && executionAttempt.requestId === retained.requestId && signedInMatch ? executionAttempt : null;
  const submitted = !!retained && accountCompletionSubmitted(retained.ownerId, retained.requestId);
  const executionNotice = shownCompletion ? null : matchingExecution?.phase === 'submitting'
    ? 'Checking your deletion result. Do not submit deletion again.'
    : matchingExecution?.phase === 'pending'
      ? 'Your deletion request is still pending. Check its status; do not submit deletion again.'
      : matchingExecution || submitted
        ? 'We could not verify the deletion result. Do not assume your account was or was not deleted. Check status or use Share Feedback; do not submit deletion again.' : null;
  const canComplete = !!user && !!retained && retained.ownerId === user.id && signedInMatch && recoverable
    && readiness(user.id, retained.requestId) && !submitted && !matchingExecution
    && (!shownCompletion || shownCompletion.outcome === 'pending');
  // J1.f/J7.d step 6: while the held status for this owner's request reads pending/ready, ask the server for its
  // owner- and request-bound readiness decision. The status reason only TRIGGERS the request; the server decision alone
  // grants it. One flight at a time; every await is fenced by completion generation and owner. Re-asked at expiry.
  const readinessWanted = !!user && !!retained && retained.ownerId === user.id && signedInMatch && recoverable
    && !submitted && !matchingExecution && shownCompletion?.outcome === 'pending' && shownCompletion.reason === 'ready';
  const [readyTick, setReadyTick] = useState(0);
  useEffect(() => {
    // An injected readiness (tests) owns the decision outright: never ask the server alongside it.
    if (completionReadiness || !readinessWanted || !user || !retained || !completionTransport) return undefined;
    const held = serverReadyRef.current;
    if (held && held.ownerId === user.id && held.requestId === retained.requestId && Date.now() < held.expiresAt) {
      const timer = setTimeout(() => setReadyTick(n => n + 1), Math.max(0, held.expiresAt - Date.now()));
      return () => clearTimeout(timer);
    }
    // A held decision that is no longer valid here is dropped at once. The render that woke this effect may have read
    // the clock just before the deadline and still shown the effect; clearing re-renders without it, so an expired
    // offer is never left on screen while the fresh decision is asked for.
    if (held) clearServerReady();
    if (readinessFlight.current) return undefined;
    readinessFlight.current = true;
    const ownerId = user.id, requestId = retained.requestId, generation = completionGeneration.current;
    const current = () => completionGeneration.current === generation && ownerAndRequest.current.ownerId === ownerId;
    void (async () => {
      let stale = false;
      try {
        const auth = await getSupabaseClient()?.auth.getSession();
        const session = auth && !auth.error ? auth.data.session : null;
        if (!current()) { stale = true; return; }
        if (!session || session.user.id !== ownerId || !session.access_token) return;
        const deadline = await requestExecutionReadiness(completionTransport, ownerId, requestId, session.access_token, Date.now);
        if (!current()) { stale = true; return; }
        if (deadline === null) return;
        const next = { ownerId, requestId, expiresAt: deadline };
        serverReadyRef.current = next;
        setServerReady(next);
      } catch { /* no decision: the effect stays unavailable */ } finally {
        readinessFlight.current = false;
        // A flight made stale by a refresh or owner change dropped its answer: run the effect again so the CURRENT
        // generation gets its own decision. A genuine unavailable answer does not re-run (no polling loop).
        if (stale) setReadyTick(n => n + 1);
      }
    })();
    return undefined;
  }, [completionReadiness, readinessWanted, user, retained, completionTransport, serverReady, readyTick, clearServerReady]);

  return <main className="mx-auto max-w-2xl px-4 pb-24 pt-28" data-testid="account-deletion-page">
    <h1 className="text-3xl font-bold">Delete account</h1>
    {!completed && <>
      <p className="mt-4">Deleting your account is permanent. Your practice data and preferences will be removed.</p>
      <p className="mt-3">Deletion requires confirmed billing cancellation and settlement of previously accepted work. It forfeits remaining paid time without a refund. Unverified outcomes remain pending.</p>
      <p className="mt-3">Your trial email is retained to prevent repeat trials. Historical billing and support records may remain.</p>
      <p className="mt-3">To keep your account and use the rest of your paid period, cancel membership instead and return here later. Cancelling membership never schedules account deletion.</p>
      {confirmationBlocked ? null : loading ? <p role="status" className="mt-6">Checking your sign-in…</p>
        : user && unavailableOwner === user.id ? (attempt.message === UNAVAILABLE_MESSAGE ? null
          : <p role="status" className="mt-6">{UNAVAILABLE_MESSAGE}</p>) : !user ?
        <p className="mt-6"><Link to="/auth/signin">Sign in</Link> before requesting a verification link.</p> : token ?
          <div className="mt-6 space-y-4">
            <label className="flex items-start gap-3"><input type="checkbox" checked={confirmed}
              onChange={(e) => { if (user) setAcknowledgement({ ownerId: user.id, checked: e.target.checked }); }} disabled={busy} />
              <span>I understand this is permanent, ends my access now, and provides no refund.</span></label>
            <Button variant="destructive" disabled={!confirmed || busy} onClick={() => { void submit('confirm'); }}>
              {busy ? 'Deleting…' : 'Permanently delete my account'}
            </Button>
          </div> : <Button className="mt-6" disabled={busy} onClick={() => { void submit('request'); }}>
            {busy ? 'Sending…' : 'Email me a verification link'}
          </Button>}
    </>}
    {user && !completed && <>
      {(!currentStatus || currentStatus.busy) && <p role="status" className="mt-6">Checking your account deletion status…</p>}
      {currentStatus && !currentStatus.busy && !currentStatus.value && <p role="status" className="mt-6">We could not verify your account deletion status. Confirmation is blocked. Check status again or use Share Feedback.</p>}
      {currentStatus?.value?.outcome === 'pending' && (executionNotice
        ? <p role="status" className="mt-6">{executionNotice}</p>
        : shownCompletion
        ? <div data-testid="account-completion-status"><AccountCompletionStatusNotice status={shownCompletion} /></div>
        : <p role="status" className="mt-6">Your deletion request is pending. Your account has not been deleted. Outstanding checkout operations: {currentStatus.value.checkoutPending}. No deletion will be retried from this page.</p>)}
      {shownCompletion?.outcome === 'pending' && shownCompletion.reason === 'save_unsettled' && <div className="mt-6 space-y-4">
        <p>If a recording was interrupted, for example because your free trial ended before you stopped it, it may not have been saved and is holding up deletion. Discarding it lets deletion continue. It cannot be saved afterwards.</p>
        <Button variant="outline" disabled={discard?.ownerId === user.id && discard.busy} onClick={() => { void discardUnsaved(); }}>
          Discard unsaved recording
        </Button>
      </div>}
      {discard?.ownerId === user.id && discard.message && <p role="status" className="mt-6">{discard.message}</p>}
      {canComplete && retained && user && <div className="mt-6 space-y-4">
        <label className="flex items-start gap-3"><input type="checkbox"
          checked={executionConfirmation?.ownerId === user.id && executionConfirmation.requestId === retained.requestId && executionConfirmation.checked}
          onChange={event => setExecutionConfirmation({ ownerId: user.id, requestId: retained.requestId, checked: event.target.checked })} />
          <span>I confirm permanent account deletion now, with no refund.</span></label>
        <Button variant="destructive" disabled={!executionConfirmation?.checked}
          onClick={() => { void completePending(); }}>Complete permanent account deletion</Button>
      </div>}
      {currentStatus && !currentStatus.busy && (confirmationBlocked || currentStatus.value?.outcome === 'pending')
        && attempt.phase !== 'pending' && <Button className="mt-6" onClick={() => {
          // A submitted effect may already have deleted Auth. Recover only through the secured read capability.
          if (submitted) refreshCompletion();
          else void refreshStatus();
        }}>Check deletion status</Button>}
    </>}
    {!user && !loading && !completed && recoverable && <>
      {executionNotice
        ? <p role="status" className="mt-6">{executionNotice}</p>
        : shownCompletion
        ? <div data-testid="account-completion-status"><AccountCompletionStatusNotice status={shownCompletion} /></div>
        : <p role="status" className="mt-6">Your deletion request is pending. Check its status here.</p>}
      <Button className="mt-6" onClick={refreshCompletion}>Check deletion status</Button>
    </>}
    {message && <p role="status" className="mt-6">{message}</p>}
    <p className="mt-6"><Link to="/">Return home</Link></p>
  </main>;
}
