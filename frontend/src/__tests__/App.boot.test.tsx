import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWithAllProviders } from '../../tests/support/test-utils/render';
import App from '../App';
import { AuthContext, type AuthContextType } from '@/contexts/AuthProvider';
import { speechRuntimeController } from '@/services/SpeechRuntimeController';
import { __resetTakeLeaseForTests, acquireTakeLease, releaseTakeLease, TAKE_LEASE_RELEASE_WAIT_MS } from '@/services/recordingLease';
import { useSessionStore } from '@/stores/useSessionStore';

// These tests load no speech model, and CI's isolated copy may not serve the packaged WASM files.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
  TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-wasm/',
  TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

const nav = vi.hoisted(() => ({ go: (_to: string, _opts?: { replace: boolean }): void => undefined }));
vi.mock('../components/Navigation', async () => {
  const { useNavigate } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  const Navigation = () => {
    const go = useNavigate();
    nav.go = (to, opts) => { void go(to, opts); };
    return <nav data-testid="navigation" />;
  };
  return { default: Navigation };
});

vi.mock('../components/ProfileGuard', () => ({
  ProfileGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../components/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../components/ui/PageTransition', () => ({
  PageTransition: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ErrorBoundary', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ui/sonner', () => ({
  Toaster: () => null,
}));

vi.mock('@/hooks/useCheckoutNotifications', () => ({
  useCheckoutNotifications: vi.fn(),
}));

vi.mock('../hooks/useCriticalQueries', () => ({
  useCriticalQueries: () => ({ isResolved: true }),
}));

vi.mock('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  // #1416 — `App` now gives `AnimatePresence` a keyed `motion.div` so `popLayout` has an immediate
  // child it can compose a ref onto. A mock that returns only `AnimatePresence` fails the moment the
  // source uses anything else, and reports it as seven unrelated routing failures.
  motion: new Proxy({}, {
    get: () => ({ children, ...rest }: { children?: React.ReactNode } & Record<string, unknown>) => (
      <div {...(rest as React.HTMLAttributes<HTMLDivElement>)}>{children}</div>
    ),
  }),
}));

vi.mock('../pages/Index', () => ({
  default: () => <div data-testid="index-page" />,
}));

vi.mock('../pages/SignInPage', () => ({
  default: () => <div data-testid="signin-page" />,
}));

vi.mock('../pages/AuthPage', () => ({
  default: () => <div data-testid="signup-page" />,
}));

vi.mock('../pages/PricingPage', () => ({
  PricingPage: () => <div data-testid="pricing-page" />,
}));

vi.mock('../pages/LegalPage', () => ({
  TermsPage: () => <div data-testid="terms-page" />,
  PrivacyPage: () => <div data-testid="privacy-page" />,
}));

vi.mock('../pages/NotFoundPage', () => ({
  NotFoundPage: () => <div data-testid="not-found-page" />,
}));

vi.mock('../pages/SessionPage', () => ({
  default: () => <div data-testid="session-page" />,
}));

vi.mock('../pages/AnalyticsPage', () => ({
  default: () => <div data-testid="analytics-page" />,
}));

vi.mock('../pages/DesignSystemPage', () => ({
  default: () => <div data-testid="design-page" />,
}));

vi.mock('../pages/OpsStatusPage', () => ({
  OpsStatusPage: () => <div data-testid="ops-page" />,
}));

vi.mock('../providers/TranscriptionProvider', () => ({
  TranscriptionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('App boot contract', () => {
  it('renders under the standard router shell without data-router-only APIs', async () => {
    renderWithAllProviders(<App />, { route: '/auth/signin' });

    expect(await screen.findByTestId('signin-page')).toBeInTheDocument();
  });
});

describe('J5.b: leaving a recording waits for the server to know it has ended', () => {
  const assign = vi.fn();
  const originalAssign = Object.getOwnPropertyDescriptor(window.location, 'assign');
  const alert = vi.fn();
  const confirm = vi.fn(() => true);
  type Answer = { data: unknown; error: unknown };
  let stopSpy: { mockRestore: () => void } | null = null;

  beforeEach(async () => {
    assign.mockClear(); alert.mockClear();
    confirm.mockClear();
    vi.stubGlobal('confirm', confirm);
    vi.stubGlobal('alert', alert);
    Object.defineProperty(window.location, 'assign', { configurable: true, value: assign });
    __resetTakeLeaseForTests();
    await acquireTakeLease({ rpc: async () => ({ data: { acquired: true }, error: null }) });
  });

  afterEach(() => {
    vi.useRealTimers(); stopSpy?.mockRestore(); vi.unstubAllGlobals();
    if (originalAssign) Object.defineProperty(window.location, 'assign', originalAssign);
    else Reflect.deleteProperty(window.location, 'assign');
    __resetTakeLeaseForTests();
    useSessionStore.setState({ isListening: false, runtimeState: 'IDLE', completedSessionId: null });
  });

  /** Record, then leave by an in-app link. Stop ends the take and starts its release; `answer` is when the server replies. */
  const leave = async (stop: () => Promise<unknown>) => {
    stopSpy = vi.spyOn(speechRuntimeController, 'stopRecording').mockImplementation(stop);
    let switchAccount: (id: string) => void = () => undefined;
    const Account = () => {
      const base = React.useContext(AuthContext) as AuthContextType;
      const [id, setId] = React.useState('account-a');
      switchAccount = setId;
      return <AuthContext.Provider value={{ ...base, user: { id } as AuthContextType['user'] }}><App /></AuthContext.Provider>;
    };
    const view = renderWithAllProviders(<Account />, { route: '/session' });
    act(() => { useSessionStore.setState({ isListening: true, completedSessionId: 'earlier-take' }); });
    vi.useFakeTimers();
    const click = async (path: string) => {
      const link = document.createElement('a');
      link.href = new URL(path, window.location.href).href; document.body.append(link);
      const followed = fireEvent.click(link); link.remove();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      return followed;
    };
    await click('/practice');
    return { click, unmount: view.unmount, switchAccount: (id: string) => act(() => { switchAccount(id); }) };
  };
  const PRACTICE = [[new URL('/practice', window.location.href).href]];
  /** Stop ends the take at once; the server answers its release only when `answer` is called. */
  const pendingLeave = async () => {
    let answer: (a: Answer) => void = () => undefined;
    const release = new Promise<Answer>((resolve) => { answer = resolve; });
    const page = await leave(async () => { useSessionStore.setState({ isListening: false, completedSessionId: 'this-take' }); void releaseTakeLease({ rpc: () => release }); });
    const settle = async () => {
      answer({ data: { released: true }, error: null });
      await act(async () => { await vi.advanceTimersByTimeAsync(TAKE_LEASE_RELEASE_WAIT_MS + 1_000); });
    };
    return { ...page, settle };
  };
  const stopThenRelease = (release: Promise<Answer>) => async () => { useSessionStore.setState({ isListening: false }); void releaseTakeLease({ rpc: () => release }); };

  it('a delayed release: stays until the server answers, then leaves once', async () => {
    let answer: (a: Answer) => void = () => undefined;
    await leave(stopThenRelease(new Promise((resolve) => { answer = resolve; })));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(assign).not.toHaveBeenCalled();
    answer({ data: { released: true }, error: null });
    await vi.advanceTimersByTimeAsync(100);
    expect(assign.mock.calls).toEqual([[new URL('/practice', window.location.href).href]]);
  });

  it('a prompt release leaves at once', async () => {
    await leave(stopThenRelease(Promise.resolve({ data: { released: true }, error: null })));
    await vi.advanceTimersByTimeAsync(50);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('a release nobody ever starts still leaves, after the bound and not before', async () => {
    await leave(async () => { useSessionStore.setState({ isListening: false }); });
    await vi.advanceTimersByTimeAsync(TAKE_LEASE_RELEASE_WAIT_MS - 100);
    expect(assign).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('a failed Stop never leaves: the person is told, and the recording keeps its lease', async () => {
    await leave(async () => { throw new Error('stop failed'); });
    await vi.advanceTimersByTimeAsync(TAKE_LEASE_RELEASE_WAIT_MS + 1_000);
    expect(assign).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('a second Leave click while leaving asks, stops and navigates nothing more: the first destination stands', async () => {
    const page = await pendingLeave();
    expect([await page.click('/practice'), await page.click('/pricing')]).toEqual([false, false]);
    await page.settle();
    expect([confirm.mock.calls.length, vi.mocked(speechRuntimeController.stopRecording).mock.calls.length]).toEqual([1, 1]);
    expect(assign.mock.calls).toEqual(PRACTICE);
  });

  it.each([
    ['the route changed', () => { nav.go('/pricing'); }],
    ['a redirect replaced the route', () => { nav.go('/pricing', { replace: true }); }],
    ['the same page was opened again', () => { nav.go('/session?review=this-take'); }],
    ['the same page was replaced for another reason', () => { nav.go('/session?tab=2', { replace: true }); }],
    ['another take was put in the URL', () => { nav.go('/session?review=other-take', { replace: true }); }],
    ['the save note came with another change', () => { nav.go('/session?review=this-take&tab=2', { replace: true }); }],
    ['the save note came with another hash', () => { nav.go('/session?review=this-take#x', { replace: true }); }],
    ['the note names a take saved before this Stop', () => {
      useSessionStore.setState({ completedSessionId: 'earlier-take' }); nav.go('/session?review=earlier-take', { replace: true });
    }],
    ['the account changed', (p: { switchAccount: (id: string) => void }) => { p.switchAccount('account-b'); }],
    ['the app unmounted', (p: { unmount: () => void }) => { p.unmount(); }],
    ['a newer recording is starting', () => { useSessionStore.setState({ runtimeState: 'INITIATING' }); }],
    ['a newer recording holds the lease', () => acquireTakeLease({ rpc: async () => ({ data: { acquired: true }, error: null }) })],
  ] as const)('an old Leave never navigates once %s', async (_why, change) => {
    const page = await pendingLeave();
    await act(async () => { await change(page); });
    await page.settle();
    expect(assign).not.toHaveBeenCalled();
  });

  it('the saved take noted in the URL by the app itself does not drop the Leave', async () => {
    const page = await pendingLeave();
    await act(async () => { nav.go('/session?review=this-take', { replace: true }); });
    await page.settle();
    expect(assign.mock.calls).toEqual(PRACTICE);
  });

  it('a newer recording that started before Stop finished is never left', async () => {
    let stopped: () => void = () => undefined;
    await leave(() => new Promise<void>((resolve) => { stopped = resolve; }));
    useSessionStore.setState({ isListening: false, runtimeState: 'INITIATING' });
    await act(async () => {
      void releaseTakeLease({ rpc: async () => ({ data: { released: true }, error: null }) });
      stopped(); await vi.advanceTimersByTimeAsync(TAKE_LEASE_RELEASE_WAIT_MS + 1_000);
    });
    expect([assign.mock.calls.length, alert.mock.calls.length]).toEqual([0, 0]);
  });

  it.each([
    ['the person left that page', () => { nav.go('/pricing'); }],
    ['a newer recording holds the lease', async () => {
      await releaseTakeLease({ rpc: async () => ({ data: { released: true }, error: null }) });
      await acquireTakeLease({ rpc: async () => ({ data: { acquired: true }, error: null }) });
    }],
  ] as const)('a late Stop failure says nothing once %s', async (_why, change) => {
    let fail: (e: Error) => void = () => undefined;
    await leave(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
    await act(async () => { await change(); });
    await act(async () => { fail(new Error('late')); await vi.advanceTimersByTimeAsync(100); });
    expect([alert.mock.calls.length, assign.mock.calls.length]).toEqual([0, 0]);
  });

  it('after a failed Stop the person can leave again', async () => {
    let fail = true;
    const page = await leave(async () => { if (fail) throw new Error('stop failed'); useSessionStore.setState({ isListening: false }); await releaseTakeLease({ rpc: async () => ({ data: { released: true }, error: null }) }); });
    expect([alert.mock.calls.length, assign.mock.calls.length]).toEqual([1, 0]);
    fail = false;
    await page.click('/practice');
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(assign.mock.calls).toEqual(PRACTICE);
  });
});
