// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Suspense, useLayoutEffect, type ReactNode } from 'react';
import { TrialServiceBoundary } from '../TrialServiceBoundary';
import { __resetSavedTakesForTests, noteSavedTake } from '@/services/telemetry/savedTakeTarget';
import { __resetAccessRefusalForTests, noteTrialEndedSaveRefused } from '@/services/accessRefusal';
import type { RecordingSubject } from '@/services/telemetry/recordingSubject';

const state = vi.hoisted(() => ({
    query: {} as Record<string, unknown>,
    payments: false,
    refetch: vi.fn(),
    mounted: vi.fn(),
    retryExpired: vi.fn(),
    user: { id: 'owner' } as { id: string } | null,
    e2e: false,
    attemptId: null as string | null,
    take: {
        runtimeState: 'IDLE' as string, engineSelectionLocked: false, pendingResolutionKind: null as string | null,
        completedSessionId: null as string | null,
    },
}));
vi.mock('@/services/SpeechRuntimeController', () => ({ speechRuntimeController: { retryExpiredTrialInitialSave: state.retryExpired } }));
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => state.query }));
vi.mock('@/config/appRuntimeConfig', () => ({ arePaymentsEnabled: () => state.payments }));
vi.mock('@/contexts/AuthProvider', () => ({ useAuthProvider: () => ({ user: state.user }) }));
vi.mock('@/config/TestFlags', () => ({ ENV: { get isE2E() { return state.e2e; } } }));
vi.mock('@/services/telemetry/journeyIdentity', async importOriginal => ({
    ...(await importOriginal<typeof import('@/services/telemetry/journeyIdentity')>()),
    currentAttemptId: () => state.attemptId,
}));
vi.mock('@/stores/useSessionStore', () => ({
    useSessionStore: (select: (s: typeof state.take) => unknown) => select(state.take),
}));

function Service() {
    state.mounted();
    return <div>PRIVATE SAVED WORK</div>;
}
const tree = (allowTakeToFinish = false) => (
    <MemoryRouter><TrialServiceBoundary allowTakeToFinish={allowTakeToFinish}><Service /></TrialServiceBoundary></MemoryRouter>
);
const sessionTree = () => tree(true);
const permit = { can_start: true, trial_active: false, trial_seconds_remaining: 0 };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    state.mounted.mockReset();
    state.retryExpired.mockReset().mockResolvedValue(false);
    state.refetch.mockReset().mockResolvedValue({});
    state.payments = false;
    state.user = { id: 'owner' };
    state.e2e = false;
    state.attemptId = null;
    __resetSavedTakesForTests();
    __resetAccessRefusalForTests();
    state.take = { runtimeState: 'IDLE', engineSelectionLocked: false, pendingResolutionKind: null, completedSessionId: null };
    state.query = {
        data: undefined, dataUpdatedAt: 1, error: null, isPending: false,
        isFetching: false, isFetchedAfterMount: true, refetch: state.refetch,
    };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('trial service payment wall', () => {
    it('does not mount service from an unknown, stale or failed answer', () => {
        state.query.isPending = true;
        const view = render(tree());
        expect(state.mounted).not.toHaveBeenCalled();
        // A neutral loader, not the payment wall, while the first answer is pending.
        expect(screen.getByTestId('trial-access-checking')).toBeInTheDocument();
        expect(screen.queryByTestId('trial-payment-wall')).not.toBeInTheDocument();
        state.query = { ...state.query, isPending: false, data: permit, isFetchedAfterMount: false };
        view.rerender(tree());
        expect(state.mounted).not.toHaveBeenCalled();
        state.query = { ...state.query, isFetchedAfterMount: true, error: new Error('network') };
        view.rerender(tree());
        expect(state.mounted).not.toHaveBeenCalled();
        expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', '/account/delete');
    });

    it('blocks all saved content and retains payment/deletion escape routes on expiry', () => {
        state.query.data = { can_start: false, error: 'trial_expired' };
        render(tree());
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
        expect(state.mounted).not.toHaveBeenCalled();
        expect(screen.getByRole('link', { name: 'View payment options' })).toHaveAttribute('href', '/pricing');
        expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', '/account/delete');
        expect(screen.getByText(/Paid continuation is not open yet/)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: /Progress|History|Export/ })).not.toBeInTheDocument();
    });

    it('does not treat a payment retry click as authorization; only the refreshed answer opens access', () => {
        state.query.data = { can_start: false, error: 'trial_expired' };
        const view = render(tree());
        fireEvent.click(screen.getByRole('button', { name: 'Check payment / retry' }));
        expect(state.refetch).toHaveBeenCalledOnce();
        expect(state.mounted).not.toHaveBeenCalled();
        state.query = { ...state.query, data: permit, dataUpdatedAt: 2 };
        view.rerender(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
    });

    it('closes access at the server-relative expiry while revalidation is pending', async () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 2 };
        render(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        await act(async () => { vi.advanceTimersByTime(2000); });
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(state.refetch).toHaveBeenCalledOnce();
    });

    it('revalidates long trials without interrupting an authorized recording every minute', async () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 300 };
        render(tree());
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(state.refetch).toHaveBeenCalledOnce();
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
    });

    it('paid confirmation opens service and a later refusal closes it', () => {
        state.query.data = permit;
        const view = render(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it('keeps a confirmed page mounted through a failed or in-flight revalidation; only a refusal closes it', () => {
        state.query.data = permit;
        const view = render(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        state.query = { ...state.query, isFetching: true };
        view.rerender(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        state.query = { ...state.query, isFetching: false, error: new Error('network blip') };
        view.rerender(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        state.query = { ...state.query, error: null, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 3 };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
    });

    it('on the recording route, a take live while confirmed finishes at expiry, then the wall shows', () => {
        state.query.data = permit;
        state.take = { runtimeState: 'RECORDING', engineSelectionLocked: true, pendingResolutionKind: null, completedSessionId: null };
        const view = render(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        // Stopping is still the take: its stop and save outcome stays on the page.
        state.take = { runtimeState: 'STOPPING', engineSelectionLocked: true, pendingResolutionKind: null, completedSessionId: null };
        view.rerender(sessionTree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        // A leftover save retry or engine lock is not a live take: once the take settles, the wall shows.
        state.take = { runtimeState: 'IDLE', engineSelectionLocked: true, pendingResolutionKind: 'full_save', completedSessionId: null };
        view.rerender(sessionTree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('J1.e: a take held through expiry whose save was refused says "not saved" on the wall', () => {
        state.query.data = permit;
        state.take = { runtimeState: 'RECORDING', engineSelectionLocked: true, pendingResolutionKind: null, completedSessionId: null };
        const view = render(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        state.take = { ...state.take, runtimeState: 'STOPPING' };
        view.rerender(sessionTree());
        // The server refused the save: the controller ends the take FAILED and no session id is ever recorded.
        state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'full_save' };
        view.rerender(sessionTree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
        expect(screen.getByTestId('trial-take-not-saved')).toHaveTextContent(
            'The recording in progress when your free trial ended was not saved.',
        );
    });

    it('#2079: the expired wall retries only the admitted unfinished initial save, without reopening the service', async () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 60 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'initial_save' };
        view.rerender(sessionTree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry Save' })); });
        expect(state.retryExpired).toHaveBeenCalledWith('owner', 'attempt-held');
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        state.user = { id: 'other' };
        view.rerender(sessionTree());
        expect(screen.queryByRole('button', { name: 'Retry Save' })).not.toBeInTheDocument();
    });

    it('#2079: a failed initial save remains retryable when expiry is discovered after Stop', async () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 60 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'initial_save' };
        view.rerender(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        expect(screen.getByRole('button', { name: 'Retry Save' })).toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        // A retry that creates the row but cannot confirm completion keeps the original slot.
        state.take = { ...state.take, pendingResolutionKind: 'full_save' };
        view.rerender(sessionTree());
        expect(screen.getByRole('button', { name: 'Retry Save' })).toBeInTheDocument();
        // Exact save receipt only: the product remains behind the wall.
        saved('held-session', 'attempt-held');
        state.take = { ...state.take, pendingResolutionKind: null, completedSessionId: 'held-session' };
        view.rerender(sessionTree());
        expect(screen.getByRole('heading', { name: 'Your recording is saved' })).toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it.each([['before Stop', true], ['after Stop', false]])('N1: a failed save of the row Start created is offered Retry Save when expiry is found %s', async (_n, expiresFirst) => {
        const expire = () => { state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 }; view.rerender(sessionTree()); };
        const fail = () => { state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'full_save' }; view.rerender(sessionTree()); };
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 60 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        if (expiresFirst) { expire(); fail(); } else { fail(); expire(); }
        expect(screen.queryByTestId('trial-take-not-saved'), 'not called unsaved while it can still be saved').not.toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry Save' })); });
        expect(state.retryExpired).toHaveBeenCalledWith('owner', 'attempt-held');
    });

    it.each([['before Stop', true], ['after Stop', false]])('N1: when the server itself refused that save because the trial ended, no Retry Save is offered (expiry found %s)', (_n, expiresFirst) => {
        const expire = () => { state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 }; view.rerender(sessionTree()); };
        // The controller records the server's refusal before it publishes the ended take.
        const fail = (owner = 'owner', attempt = 'attempt-held') => {
            noteTrialEndedSaveRefused(owner, attempt);
            state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'full_save' }; view.rerender(sessionTree());
        };
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 60 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        if (expiresFirst) { expire(); fail(); } else { fail(); expire(); }
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Retry Save' }), 'a retry the server will refuse again is not offered').not.toBeInTheDocument();
        // A take the wall kept open past the refusal is told plainly; one that ended first shows the plain wall, as before.
        expect(screen.queryByTestId('trial-take-not-saved')?.textContent ?? null)
            .toBe(expiresFirst ? 'The recording in progress when your free trial ended was not saved.' : null);
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it.each([['another account', 'someone-else', 'attempt-held'], ['another recording', 'owner', 'attempt-other']])('N1 control: a refusal recorded for %s does not withdraw this take\'s Retry Save', (_n, owner, attempt) => {
        noteTrialEndedSaveRefused(owner, attempt);
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 60 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'full_save' }; view.rerender(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 }; view.rerender(sessionTree());
        expect(screen.getByRole('button', { name: 'Retry Save' })).toBeInTheDocument();
    });

    it('#2079: a fresh expired page or unrelated paid take never offers this exception', () => {
        state.query.data = { can_start: false, error: 'trial_expired' };
        state.take = { ...state.take, pendingResolutionKind: 'initial_save' };
        const view = render(sessionTree());
        expect(screen.queryByRole('button', { name: 'Retry Save' })).not.toBeInTheDocument();
        state.query.data = permit;
        state.attemptId = 'paid-attempt';
        state.take = { ...state.take, runtimeState: 'RECORDING', pendingResolutionKind: null };
        view.rerender(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        state.take = { ...state.take, runtimeState: 'FAILED', pendingResolutionKind: 'initial_save' };
        view.rerender(sessionTree());
        expect(screen.queryByRole('button', { name: 'Retry Save' })).not.toBeInTheDocument();
    });

    const saved = (sessionId: string, attemptId: string) =>
        noteSavedTake(sessionId, { subject_attempt_id: attemptId } as RecordingSubject);
    const NOTICE_COPY = 'Coaching requires a subscription. Checkout isn\u2019t open during the free pilot.';
    /** Confirms a take as 'attempt-held', then lets the trial expire while it is still recording. */
    const holdTakeThroughExpiry = (refusal: Record<string, unknown> = { can_start: false, error: 'trial_expired' }) => {
        state.query.data = permit;
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING', engineSelectionLocked: true };
        const view = render(sessionTree());
        state.query = { ...state.query, data: refusal, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        return view;
    };
    const endTake = (view: ReturnType<typeof render>, completedSessionId: string | null) => {
        state.take = { ...state.take, runtimeState: 'READY', completedSessionId };
        view.rerender(sessionTree());
    };

    it('J1.e (option A): the held take that saved shows the coaching subscription notice, then the wall', () => {
        const view = holdTakeThroughExpiry();
        saved('held-session', 'attempt-held');
        endTake(view, 'held-session');
        const notice = screen.getByTestId('trial-coaching-subscribe-notice');
        expect(screen.getByRole('heading', { name: 'Your recording is saved' })).toBeInTheDocument();
        expect(notice).toHaveTextContent(NOTICE_COPY);
        // Notice first: the wall, the saved work and every checkout or pricing route stay closed behind it.
        expect(screen.queryByTestId('trial-payment-wall')).not.toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
        expect(screen.queryByTestId('trial-take-not-saved')).not.toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it('J1.e: expiry learned just after the exact trial take saves still shows the notice before the wall', () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 300 };
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING' };
        const view = render(sessionTree());
        saved('held-session', 'attempt-held');
        endTake(view, 'held-session');
        expect(state.refetch).toHaveBeenCalledOnce();
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        expect(screen.getByTestId('trial-coaching-subscribe-notice')).toHaveTextContent(NOTICE_COPY);
        expect(screen.queryByTestId('trial-payment-wall')).not.toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it('J1.e control: a fresh permit after save prevents a later expiry from borrowing that take', () => {
        const activeTrial = { ...permit, trial_active: true, trial_seconds_remaining: 300 };
        state.query.data = activeTrial;
        state.attemptId = 'attempt-held';
        state.take = { ...state.take, runtimeState: 'RECORDING' };
        const view = render(sessionTree());
        saved('held-session', 'attempt-held');
        endTake(view, 'held-session');
        state.query = { ...state.query, data: activeTrial, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 3 };
        view.rerender(sessionTree());
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('J1.e control: a session id that predates the held take is not its save', () => {
        state.take = { ...state.take, completedSessionId: 'earlier-session' };
        saved('earlier-session', 'attempt-earlier');
        const view = holdTakeThroughExpiry();
        endTake(view, 'earlier-session');
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
        expect(screen.getByTestId('trial-take-not-saved')).toBeInTheDocument();
    });

    it('J1.e control: a different take saving later under the same account is not the held take', () => {
        const view = holdTakeThroughExpiry();
        saved('other-session', 'attempt-other');
        endTake(view, 'other-session');
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
        expect(screen.getByTestId('trial-take-not-saved')).toBeInTheDocument();
    });

    it('J1.e control: the held take saving after an account switch shows no notice to the new account', () => {
        const view = holdTakeThroughExpiry();
        saved('held-session', 'attempt-held');
        state.user = { id: 'someone-else' };
        endTake(view, 'held-session');
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it('J1.e control: a refusal that is not a trial expiry shows no subscription notice', () => {
        const view = holdTakeThroughExpiry({ can_start: false, error: 'account_inactive' });
        saved('held-session', 'attempt-held');
        endTake(view, 'held-session');
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('J1.e control: with no take held, an expiry goes straight to the wall', () => {
        state.attemptId = 'attempt-held';
        saved('held-session', 'attempt-held');
        state.take = { runtimeState: 'READY', engineSelectionLocked: false, pendingResolutionKind: null, completedSessionId: 'held-session' };
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' } };
        render(sessionTree());
        expect(screen.queryByTestId('trial-coaching-subscribe-notice')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
        expect(screen.queryByTestId('trial-take-not-saved')).not.toBeInTheDocument();
    });

    it('a live take keeps no other route open after a refusal', () => {
        state.query.data = permit;
        state.take = { runtimeState: 'RECORDING', engineSelectionLocked: true, pendingResolutionKind: 'full_save', completedSessionId: null };
        const view = render(tree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('a parked start that resumes after the refusal gets no exception', () => {
        state.query.data = permit;
        const view = render(sessionTree());
        state.query = { ...state.query, data: { can_start: false, error: 'trial_expired' }, dataUpdatedAt: 2 };
        view.rerender(sessionTree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        state.take = { runtimeState: 'RECORDING', engineSelectionLocked: true, pendingResolutionKind: null, completedSessionId: null };
        view.rerender(sessionTree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('a live take never opens a page that was not confirmed on this mount', () => {
        state.take = { runtimeState: 'RECORDING', engineSelectionLocked: true, pendingResolutionKind: 'full_save', completedSessionId: null };
        state.query.data = { can_start: false, error: 'trial_expired' };
        render(sessionTree());
        expect(state.mounted).not.toHaveBeenCalled();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('a trial answer with no seconds value is not an expiry: the page stays open and is rechecked', async () => {
        // The shape the E2E and MSW mocks return.
        state.query.data = { can_start: true, trial_active: true };
        render(tree());
        await act(async () => { vi.advanceTimersByTime(130_000); });
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        expect(state.refetch).toHaveBeenCalled();
    });

    it('a failed revalidation does not extend the trial deadline', async () => {
        state.query = { ...state.query, data: { ...permit, trial_active: true, trial_seconds_remaining: 90 }, errorUpdatedAt: 0 };
        const view = render(tree());
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(state.refetch).toHaveBeenCalledOnce();
        state.query = { ...state.query, error: new Error('offline'), errorUpdatedAt: 61_000 };
        view.rerender(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        await act(async () => { vi.advanceTimersByTime(30_000); });
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
    });

    it('keeps rechecking a long trial after a failed revalidation', async () => {
        state.query = { ...state.query, data: { ...permit, trial_active: true, trial_seconds_remaining: 600 }, errorUpdatedAt: 0 };
        const view = render(tree());
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(state.refetch).toHaveBeenCalledTimes(1);
        state.query = { ...state.query, error: new Error('offline'), errorUpdatedAt: 61_000 };
        view.rerender(tree());
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(state.refetch).toHaveBeenCalledTimes(2);
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
    });

    it('after the deadline, a failing server is asked once per answer, not in a loop', async () => {
        state.query = { ...state.query, data: { ...permit, trial_active: true, trial_seconds_remaining: 2 }, errorUpdatedAt: 0 };
        const view = render(tree());
        await act(async () => { vi.advanceTimersByTime(2000); });
        expect(state.refetch).toHaveBeenCalledTimes(1);
        for (let i = 1; i <= 3; i += 1) {
            state.query = { ...state.query, error: new Error('offline'), errorUpdatedAt: 2000 + i };
            view.rerender(tree());
            await act(async () => { vi.advanceTimersByTime(3000); });
        }
        expect(state.refetch).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('a fresh 30-day trial stays open: no timer is scheduled past the browser limit (Codex P1)', async () => {
        const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 30 * 24 * 60 * 60 };
        render(tree());
        await act(async () => { vi.advanceTimersByTime(1); });
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        for (let minute = 0; minute < 3; minute += 1) {
            await act(async () => { vi.advanceTimersByTime(60_000); });
        }
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        expect(state.refetch).toHaveBeenCalledTimes(3);
        const delays = setTimeoutSpy.mock.calls.map(([, ms]) => ms ?? 0);
        expect(Math.max(...delays)).toBeLessThanOrEqual(2_147_483_647);
        setTimeoutSpy.mockRestore();
    });

    it('a trial that ends while the page is open closes on time, not up to a minute late', async () => {
        state.query.data = { ...permit, trial_active: true, trial_seconds_remaining: 150 };
        render(tree());
        await act(async () => { vi.advanceTimersByTime(149_000); });
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        await act(async () => { vi.advanceTimersByTime(1_000); });
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Your free trial has ended' })).toBeInTheDocument();
    });

    it('a successful answer without can_start true is a refusal, even on a confirmed page', () => {
        state.query.data = permit;
        const view = render(tree());
        state.query = { ...state.query, data: { can_start: null }, dataUpdatedAt: 2 };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        expect(screen.getByTestId('trial-payment-wall')).toBeInTheDocument();
    });

    it('a confirmation for one account does not carry over to another', () => {
        state.query.data = permit;
        const view = render(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        state.user = { id: 'someone-else' };
        state.query = { ...state.query, isFetchedAfterMount: false, isFetching: true };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
        // Switching back does not revive the earlier confirmation; it needs a fresh answer.
        state.user = { id: 'owner' };
        view.rerender(tree());
        expect(screen.queryByText('PRIVATE SAVED WORK')).not.toBeInTheDocument();
    });

    it('offers billing and deletion from the wall, and no saved-work route', () => {
        state.query.data = { can_start: false, error: 'trial_expired' };
        render(tree());
        expect(screen.getByRole('link', { name: 'Manage billing' })).toHaveAttribute('href', '/account');
        expect(screen.getByRole('link', { name: 'Delete account' })).toHaveAttribute('href', '/account/delete');
        const hrefs = screen.getAllByRole('link').map(link => link.getAttribute('href'));
        expect(hrefs.sort()).toEqual(['/account', '/account/delete', '/pricing']);
    });

    it('passes through only in the E2E no-session probe path, never for a signed-out production render', () => {
        state.user = null;
        state.query = { ...state.query, data: undefined, isPending: true, isFetchedAfterMount: false };
        const view = render(tree());
        expect(state.mounted).not.toHaveBeenCalled();
        state.e2e = true;
        view.rerender(tree());
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
    });

    it('keeps a lazy page suspend below the route wrapper once access is confirmed', async () => {
        // App renders admitted pages as lazy chunks inside an outer Suspense, under the route's enter animation.
        // That wrapper is already mounted while access is checked. If the page's first suspend reached the outer
        // Suspense, React would hide the wrapper and detach it, which stops framer-motion's enter fade at opacity 0.
        const wrapper = { attached: 0, detached: 0 };
        function RouteWrapper({ children }: { children: ReactNode }) {
            useLayoutEffect(() => {
                wrapper.attached += 1;
                return () => { wrapper.detached += 1; };
            }, []);
            return <div data-testid="route-wrapper">{children}</div>;
        }
        let release!: () => void;
        const chunk = new Promise<void>(resolve => { release = resolve; });
        let loaded = false;
        function LazyPage() {
            if (!loaded) throw chunk;
            return <Service />;
        }
        const appTree = () => (
            <MemoryRouter>
                <Suspense fallback={<div>OUTER PAGE LOADER</div>}>
                    <RouteWrapper><TrialServiceBoundary><LazyPage /></TrialServiceBoundary></RouteWrapper>
                </Suspense>
            </MemoryRouter>
        );
        state.query.isPending = true;
        const view = render(appTree());
        expect(wrapper).toEqual({ attached: 1, detached: 0 });

        state.query = { ...state.query, isPending: false, data: permit };
        view.rerender(appTree());
        expect(screen.queryByText('OUTER PAGE LOADER')).not.toBeInTheDocument();
        expect(screen.getByTestId('route-wrapper')).toBeVisible();
        expect(screen.getByTestId('trial-access-checking')).toBeInTheDocument();
        expect(wrapper).toEqual({ attached: 1, detached: 0 });

        loaded = true;
        await act(async () => { release(); await chunk; });
        expect(screen.getByText('PRIVATE SAVED WORK')).toBeInTheDocument();
        expect(wrapper).toEqual({ attached: 1, detached: 0 });
    });
});
