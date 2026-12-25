import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useUsageLimit } from '@/hooks/useUsageLimit';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { useSessionStore } from '@/stores/useSessionStore';
import { Button } from '@/components/ui/button';
import { arePaymentsEnabled } from '@/config/appRuntimeConfig';
import { ENV } from '@/config/TestFlags';
import { currentAttemptId } from '@/services/telemetry/journeyIdentity';
import { savedTakeAttempt } from '@/services/telemetry/savedTakeTarget';
import { trialEndedSaveRefused } from '@/services/accessRefusal';

/**
 * Account surfaces an expired, unpaid account can still reach from the payment wall. Each route listed here
 * must stay OUTSIDE TrialServiceBoundary in App.tsx. If the PO allows a data export before deletion, add its
 * route here and leave that route outside the boundary; nothing else on the wall changes.
 */
const PAYMENT_WALL_ACCOUNT_LINKS: ReadonlyArray<{ to: string; label: string }> = Object.freeze([
    { to: '/account', label: 'Manage billing' },
    { to: '/account/delete', label: 'Delete account' },
]);

/** The longest a confirmed trial page goes without asking the server again. */
const RECHECK_MS = 60_000;

/**
 * PO 2026-11-14: "no usage after 1st month if no payment". Wraps every product and saved-work route.
 *
 * UI boundary only: the database must independently enforce product access. Never use the profile's legacy
 * trial timestamp, the URL, or checkout return parameters as proof of payment.
 *
 * - Only a fresh server permit (`can_start === true`, fetched after this mount, no error) opens it.
 * - Any other successful server answer, or the server-relative trial deadline, closes it. The deadline is held
 *   on a monotonic clock from the answer that set it, so a failed or blocked revalidation cannot extend it.
 * - A failed or in-flight revalidation alone never tears down a page that was already confirmed; it is retried.
 * - With `allowTakeToFinish` (the recording route only), a recording that was already live while access was
 *   confirmed is left to finish after expiry. If that exact take saved (same recording attempt, same account) on a
 *   trial expiry, a static notice says coaching requires a subscription, and Continue leads to the wall (J1.e,
 *   PO option A). Otherwise the wall shows as soon as the take ends and says that recording was not saved.
 */
export function TrialServiceBoundary({ children, allowTakeToFinish = false }: { children: ReactNode; allowTakeToFinish?: boolean }) {
    const { user } = useAuthProvider();
    const access = useUsageLimit();
    const { data, dataUpdatedAt, errorUpdatedAt, refetch } = access;
    const [expiredAnswer, setExpiredAnswer] = useState<number | null>(null);
    const deadline = useRef<{ answer: number; at: number | null } | null>(null);
    const confirmedFor = useRef<string | null>(null);
    const takeStartedConfirmed = useRef(false);
    // J1.e: a take this page kept open past a refusal, bound to its own recording attempt and account. Once it ends,
    // the page is replaced, so the notice or the wall says whether THAT take saved. Any completed session id is not
    // enough: an earlier take's id, or another take saving later, must not stand in for the held one.
    const takeHeldPastRefusal = useRef(false);
    const heldTake = useRef<{ attemptId: string | null; ownerId: string | null } | null>(null);
    // The server may shorten a trial between polls. Remember only an actual trial recording this page admitted,
    // and keep its exact newly saved take long enough to settle one access read at Stop.
    const finishingTrial = useRef<{
        attemptId: string; ownerId: string; previousSessionId: string | null;
        recheckFrom: number | null; recheckError: number | null; requested: boolean;
    } | null>(null);
    const completedSessionId = useSessionStore(s => s.completedSessionId);
    const pendingSave = useSessionStore(s => s.pendingResolutionKind);
    const retryTrial = useRef<string | null>(null);
    const [retryStatus, setRetryStatus] = useState<{ key: string; state: 'busy' | 'failed' } | null>(null);
    const [continuedPastNotice, setContinuedPastNotice] = useState<string | null>(null);
    // A take is live from RECORDING through STOPPING, so its stop and save outcome stays visible on the page.
    const takeLive = useSessionStore(s => s.runtimeState === 'RECORDING' || s.runtimeState === 'STOPPING');
    const expiryRefetchedFor = useRef<number | null>(null);
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (data?.can_start !== true || data.trial_active !== true) return;
        if (deadline.current?.answer !== dataUpdatedAt) {
            const seconds = data.trial_seconds_remaining;
            // A missing value is not an expiry: the server's can_start stays the authority and is asked again below.
            const known = typeof seconds === 'number' && Number.isFinite(seconds);
            deadline.current = { answer: dataUpdatedAt, at: known ? performance.now() + Math.max(0, seconds) * 1000 : null };
        }
        const { at } = deadline.current;
        const remaining = at === null ? Infinity : at - performance.now();
        if (remaining <= 0) {
            setExpiredAnswer(dataUpdatedAt);
            // Ask once per expired answer. A failed attempt changes errorUpdatedAt and reruns this effect, so an
            // unconditional refetch here would loop while the server is unreachable; the wall's retry button stays.
            if (expiryRefetchedFor.current !== dataUpdatedAt) {
                expiryRefetchedFor.current = dataUpdatedAt;
                void refetch();
            }
            return;
        }
        // One timer, never longer than RECHECK_MS: browser timers overflow above 2^31-1 ms (about 24.9 days) and
        // would fire at once for a fresh 30-day trial. Each wake rechecks the server and re-arms this effect
        // (tick), so the close lands within RECHECK_MS of the deadline even when the deadline is weeks away.
        const timer = window.setTimeout(() => {
            if (at !== null && performance.now() >= at) {
                setExpiredAnswer(dataUpdatedAt);
                expiryRefetchedFor.current = dataUpdatedAt;
            }
            void refetch();
            setTick(t => t + 1);
        }, Math.min(remaining, RECHECK_MS));
        return () => window.clearTimeout(timer);
    }, [data, dataUpdatedAt, errorUpdatedAt, refetch, tick]);

    useEffect(() => {
        const trial = finishingTrial.current;
        if (!trial || trial.recheckFrom === null || trial.requested || takeLive || trial.ownerId !== user?.id
            || !data?.can_start || dataUpdatedAt !== trial.recheckFrom || expiredAnswer === dataUpdatedAt
            || completedSessionId === trial.previousSessionId || savedTakeAttempt(completedSessionId) !== trial.attemptId) return;
        trial.requested = true;
        void refetch();
    }, [completedSessionId, data, dataUpdatedAt, expiredAnswer, refetch, takeLive, user?.id]);

    // Mirrors ProtectedRoute's E2E-only no-session probe path (ENV.isE2E is false in production builds).
    // With no session there is no entitlement question to ask; the server still refuses every product call.
    if (!user && ENV.isE2E) return <Admitted>{children}</Admitted>;

    const userId = user?.id ?? null;
    const deadlinePassed = expiredAnswer !== null && expiredAnswer === access.dataUpdatedAt;
    const permitted = access.data?.can_start === true && !deadlinePassed;
    const freshPermit = permitted && access.isFetchedAfterMount && !access.error;
    // Any successful answer that is not a permit is a refusal, as is the deadline reached on this page.
    const refused = (access.data != null && access.data.can_start !== true) || deadlinePassed;
    if (confirmedFor.current !== userId) {
        confirmedFor.current = null;
        takeStartedConfirmed.current = false;
        takeHeldPastRefusal.current = false;
        heldTake.current = null;
        finishingTrial.current = null;
        retryTrial.current = null;
    }
    if (freshPermit) confirmedFor.current = userId;
    const confirmed = confirmedFor.current !== null && confirmedFor.current === userId;

    if (!takeLive) takeStartedConfirmed.current = false;
    else if (confirmed && !refused) takeStartedConfirmed.current = true;

    if (allowTakeToFinish && confirmed && takeLive && !refused && access.data?.trial_active === true && userId) {
        const attemptId = currentAttemptId();
        if (attemptId && finishingTrial.current?.attemptId !== attemptId) {
            finishingTrial.current = { attemptId, ownerId: userId, previousSessionId: completedSessionId,
                recheckFrom: null, recheckError: null, requested: false };
        }
    }
    let recentlySavedTrial = finishingTrial.current;
    if (!takeLive && recentlySavedTrial) {
        const newlySaved = completedSessionId !== recentlySavedTrial.previousSessionId
            && savedTakeAttempt(completedSessionId) === recentlySavedTrial.attemptId;
        const trialKey = `${recentlySavedTrial.ownerId}:${recentlySavedTrial.attemptId}`;
        // Either save of this take can fail at Stop: creating its row, or completing the row Start created.
        if (pendingSave === 'initial_save' || pendingSave === 'full_save') retryTrial.current = trialKey;
        const ownedInitialRetry = retryTrial.current === trialKey
            && (pendingSave === 'initial_save' || pendingSave === 'full_save');
        if ((!newlySaved && !ownedInitialRetry) || (newlySaved && !refused && recentlySavedTrial.recheckFrom !== null
            && (access.dataUpdatedAt !== recentlySavedTrial.recheckFrom || errorUpdatedAt !== recentlySavedTrial.recheckError))) {
            finishingTrial.current = recentlySavedTrial = null;
        } else if (newlySaved && !refused && recentlySavedTrial.recheckFrom === null) {
            recentlySavedTrial.recheckFrom = access.dataUpdatedAt;
            recentlySavedTrial.recheckError = errorUpdatedAt;
        }
    }

    if (freshPermit || (confirmed && !refused)) {
        takeHeldPastRefusal.current = false;
        heldTake.current = null;
        return <Admitted>{children}</Admitted>;
    }
    if (allowTakeToFinish && confirmed && takeLive && takeStartedConfirmed.current) {
        if (!takeHeldPastRefusal.current) heldTake.current = { attemptId: currentAttemptId(), ownerId: userId };
        takeHeldPastRefusal.current = true;
        return <Admitted>{children}</Admitted>;
    }

    const expired = deadlinePassed || (refused && access.data?.error === 'trial_expired');
    const held = takeHeldPastRefusal.current ? heldTake.current : recentlySavedTrial;
    const heldTakeSaved = held !== null && held.attemptId !== null && held.ownerId === userId
        && savedTakeAttempt(completedSessionId) === held.attemptId;
    if (expired && heldTakeSaved && continuedPastNotice !== held.attemptId) {
        const attemptId = held.attemptId;
        return <CoachingSubscriptionNotice onContinue={() => setContinuedPastNotice(attemptId)} />;
    }
    const retryKey = recentlySavedTrial ? `${recentlySavedTrial.ownerId}:${recentlySavedTrial.attemptId}` : null;
    const retryAllowed = expired && allowTakeToFinish && recentlySavedTrial?.ownerId === userId
        && retryKey !== null && retryTrial.current === retryKey
        && (pendingSave === 'initial_save' || pendingSave === 'full_save') && !heldTakeSaved
        // The server's own trial-ended refusal of this take's save is final: no retry that it would refuse again.
        && !trialEndedSaveRefused(recentlySavedTrial.ownerId, recentlySavedTrial.attemptId);
    const retryBusy = retryStatus?.key === retryKey && retryStatus?.state === 'busy';
    const checking = access.isPending || access.isFetching;
    if (!refused && checking) {
        return <AccessChecking />;
    }
    return (
        <main className="mx-auto max-w-xl px-6 pb-16 pt-28" data-testid="trial-payment-wall">
            <h1 className="text-2xl font-bold">
                {expired ? 'Your free trial has ended' : 'We could not confirm your access'}
            </h1>
            <p className="mt-4">
                {expired
                    ? 'Payment is required to use SpeakSharp or view your saved work. Your account stays inactive until payment is confirmed. You can still delete your account.'
                    : 'Try again, or manage or delete your account below. Your saved work is not loaded until access is confirmed.'}
            </p>
            {takeHeldPastRefusal.current && !heldTakeSaved && !retryAllowed && (
                <p className="mt-4" role="status" data-testid="trial-take-not-saved">
                    {expired ? 'The recording in progress when your free trial ended was not saved.' : 'The recording in progress was not saved.'}
                </p>
            )}
            {retryAllowed && recentlySavedTrial && retryKey && (
                <div className="mt-4">
                    <p>Your recording finished. You can retry saving this recording without starting another session. Keep this page open.</p>
                    <Button disabled={retryBusy} onClick={() => { void (async () => {
                        const { ownerId, attemptId } = recentlySavedTrial;
                        setRetryStatus({ key: retryKey, state: 'busy' });
                        try {
                            const { speechRuntimeController } = await import('@/services/SpeechRuntimeController');
                            const saved = await speechRuntimeController.retryExpiredTrialInitialSave(ownerId, attemptId);
                            setRetryStatus(saved ? null : { key: retryKey, state: 'failed' });
                        } catch {
                            setRetryStatus({ key: retryKey, state: 'failed' });
                        }
                    })(); }}>{retryBusy ? 'Saving…' : 'Retry Save'}</Button>
                    {retryStatus?.key === retryKey && retryStatus.state === 'failed' && (
                        <p role="status">Save not confirmed. Please retry.</p>
                    )}
                </div>
            )}
            {expired && !arePaymentsEnabled() && (
                <p className="mt-4">Paid continuation is not open yet. Your account will remain inactive; no payment can be taken here.</p>
            )}
            <div className="mt-6 flex flex-wrap gap-3">
                {expired && <Button asChild><Link to="/pricing">View payment options</Link></Button>}
                <Button variant="outline" disabled={checking} onClick={() => { void access.refetch(); }}>
                    {checking ? 'Checking access…' : 'Check payment / retry'}
                </Button>
                {PAYMENT_WALL_ACCOUNT_LINKS.map(link => (
                    <Button key={link.to} asChild variant={link.to === '/account/delete' ? 'ghost' : 'outline'}>
                        <Link to={link.to}>{link.label}</Link>
                    </Button>
                ))}
            </div>
        </main>
    );
}

/**
 * J1.e (PO option A): the take that crossed trial expiry saved; coaching it needs a subscription. Static by design:
 * no review, transcript, coaching request or checkout route is reachable from here, and Continue shows the wall.
 */
function CoachingSubscriptionNotice({ onContinue }: { onContinue: () => void }) {
    return (
        <main className="mx-auto max-w-xl px-6 pb-16 pt-28" data-testid="trial-coaching-subscribe-notice">
            <h1 className="text-2xl font-bold">Your recording is saved</h1>
            <p className="mt-4">Coaching requires a subscription. Checkout isn’t open during the free pilot.</p>
            <div className="mt-6">
                <Button onClick={onContinue}>Continue</Button>
            </div>
        </main>
    );
}

function AccessChecking() {
    return (
        <div className="flex h-[50vh] w-full items-center justify-center" data-testid="trial-access-checking"
            role="status" aria-label="Checking your access">
            <Loader2 className="h-8 w-8 animate-spin text-signature-text" />
        </div>
    );
}

/**
 * The admitted pages are lazy chunks. They are first rendered here, after the access check, by which time the
 * route's enter animation (App's route-presence-child and PageTransition) is already mounted and running. Without
 * a boundary of our own, that first suspend reaches App's outer Suspense, which hides the already-shown route
 * subtree; framer-motion stops the hidden elements' enter animation and never restarts it, so the route stays at
 * opacity 0. Catching the suspend here keeps it below the animated wrappers.
 */
function Admitted({ children }: { children: ReactNode }) {
    return <Suspense fallback={<AccessChecking />}>{children}</Suspense>;
}
