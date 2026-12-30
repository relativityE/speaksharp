import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import AccountDeletionPage from '../AccountDeletionPage';
import { AuthProvider, useAuthProvider } from '@/contexts/AuthProvider';
import { SingleBrowserInstance } from '@/components/SingleBrowserInstance';
import { completionCapabilities } from '@/services/accountCompletionStatus';
import { deletionConfirmationHandoff } from '@/services/accountDeletionConfirmation';

/*
 * J1.f / J7.d regression: a confirmed deletion signs the user out, and the one-instance wrapper then swaps
 * `<AccountAppInstance key={owner}>` for a fragment, which remounts the routed page. These tests drive the REAL
 * AuthProvider sign-out through the REAL SingleBrowserInstance/AccountAppInstance (only the network client and the
 * browser lock manager are synthetic), so the remount actually happens, unlike the page tests that stub signOut.
 */
const h = vi.hoisted(() => ({
  session: null as null | { user: { id: string }; access_token: string },
  client: null as unknown,
  token: null as string | null,
}));
// Keeps the speech engine's asset files out of this test: the evidence run refuses to load them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => h.client }));
vi.mock('@/services/accountDeletionVerification', () => ({
  accountDeletionToken: () => h.token,
  clearAccountDeletionToken: () => { h.token = null; },
  consumeAccountDeletionToken: (expected: string) => {
    if (h.token !== expected) return false;
    h.token = null;
    return true;
  },
}));
vi.mock('@/services/AnalyticsBuffer', () => ({ analyticsBuffer: {
  identify: vi.fn(), resetIdentity: vi.fn(), isIdentified: vi.fn(() => false),
  setInternalTesterClaim: vi.fn(), setCanaryClaim: vi.fn(),
} }));

const requestId = '44444444-4444-4444-8444-444444444444';
const key = 'b'.repeat(64);
const DELETED = 'Your account has been deleted.';
const DELETED_NOTICE = 'Your account has been deleted. Your trial email is retained to prevent repeat trials. Historical billing and support records may remain.';
const SIGN_IN_FIRST = /before requesting a verification link/;
let sequence = 0;
let statusReply: unknown;
let executeReply: unknown;
let confirmReply: unknown;

function atomicLocks() {
  const held = new Set<string>();
  return {
    request: vi.fn(async (name: string, _options: LockOptions, grant: (lock: Lock | null) => Promise<void>) => {
      if (held.has(name)) return grant(null);
      held.add(name);
      try { await grant({ name, mode: 'exclusive' }); } finally { held.delete(name); }
    }),
  };
}

function signIn(id: string) {
  h.session = { user: { id }, access_token: `test-only-${id}` };
}

const authListeners = new Set<(event: string, session: unknown) => void>();
const transport = vi.fn<typeof fetch>();
const signOutCalls = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  completionCapabilities.clear();
  deletionConfirmationHandoff.clear();
  h.token = null;
  statusReply = { outcome: 'pending', requestId, phase: 'pending', destructiveEnabled: false, checkoutPending: 0 };
  executeReply = { outcome: 'completed', requestId, accountDeleted: true, canRetry: false };
  confirmReply = null;
  signIn(`11111111-1111-4111-8111-${String(++sequence).padStart(12, '0')}`);
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: h.session }, error: null })),
    // Both AuthProvider and AccountAppInstance subscribe; every subscriber hears the event, as with the real client.
    onAuthStateChange: vi.fn((listener: (event: string, session: unknown) => void) => {
      authListeners.add(listener);
      return { data: { subscription: { unsubscribe: () => { authListeners.delete(listener); } } } };
    }),
    signOut: vi.fn(async () => { signOutCalls(); h.session = null; return { error: null }; }),
    admin: { signOut: vi.fn(async () => { signOutCalls(); h.session = null; return { error: null }; }) },
  };
  const query = { select: vi.fn(), eq: vi.fn(), single: vi.fn(async () => ({ data: null, error: null })), maybeSingle: vi.fn(async () => ({ data: null, error: null })) };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  const rpc = vi.fn(() => {
    const result = Promise.resolve({ data: true, error: null });
    return Object.assign(result, { setHeader: () => result, abortSignal: () => result });
  });
  h.client = {
    auth,
    rpc,
    from: vi.fn(() => query),
    functions: { invoke: vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'status') return { data: statusReply, error: null };
      if (options.body.action === 'confirm' && confirmReply) return { data: confirmReply, error: null };
      return { data: null, error: new Error('unexpected invoke in this regression') };
    }) },
  };
  transport.mockReset();
  transport.mockImplementation(async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    if (body.action === 'completion_status_issue') return Response.json({ outcome: 'status_capability', requestId, token: key, expiresAt: Date.now() + 60_000 });
    if (body.action === 'completion_status_ack') return Response.json({ outcome: 'status_acknowledged', requestId });
    if (body.action === 'completion_status_read') return Response.json({ outcome: 'pending', requestId, reason: 'ready', canRetry: false });
    if (body.action === 'completion_execute') return Response.json(executeReply);
    throw new Error('unexpected synthetic transport call');
  });
  vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
  vi.stubGlobal('fetch', transport);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: atomicLocks() }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  completionCapabilities.clear();
  signOutCalls.mockReset();
  authListeners.clear();
});

let goTo: ((path: string) => void) | undefined;
function Navigator() {
  const navigate = useNavigate();
  goTo = (path) => { void navigate(path); };
  return null;
}
let authApi: ReturnType<typeof useAuthProvider> | undefined;
function AuthProbe() {
  authApi = useAuthProvider();
  return <span data-testid="auth-state">{authApi.user ? 'signed-in' : 'signed-out'}</span>;
}

function renderApp() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><AuthProvider>
    <MemoryRouter initialEntries={['/account/delete']}>
      <AuthProbe />
      <Navigator />
      <SingleBrowserInstance>
        <Routes>
          <Route path="/account/delete" element={<AccountDeletionPage completionReadiness={() => true} />} />
          <Route path="/" element={<p>home page</p>} />
        </Routes>
      </SingleBrowserInstance>
    </MemoryRouter>
  </AuthProvider></QueryClientProvider>);
}

async function switchAccount(id: string) {
  signIn(id);
  await act(async () => { for (const listener of [...authListeners]) listener('SIGNED_IN', h.session); });
}

async function completeDeletion() {
  const button = await screen.findByRole('button', { name: 'Complete permanent account deletion' }, { timeout: 5_000 });
  fireEvent.click(screen.getByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }));
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

describe('deletion confirmation across the real sign-out (J1.f / J7.d)', () => {
  it('keeps "Your account has been deleted." visible after the real sign-out remounts the page', async () => {
    renderApp();
    await completeDeletion();
    await waitFor(() => expect(signOutCalls).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out'));
    expect(await screen.findByText(DELETED)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(DELETED);
    // The signed-out deletion page must not offer the request flow again.
    expect(screen.queryByText(SIGN_IN_FIRST)).not.toBeInTheDocument();
  });

  it('confirm path: the verified deletion notice also survives the real sign-out remount', async () => {
    h.token = 'c'.repeat(64);
    statusReply = { outcome: 'not_pending', destructiveEnabled: false };
    confirmReply = { outcome: 'deleted', accountDeleted: true, billingClosed: true, customerDeleted: true };
    renderApp();
    fireEvent.click(await screen.findByRole('checkbox', { name: /I understand this is permanent/ }, { timeout: 5_000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out'));
    expect(await screen.findByText(DELETED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(SIGN_IN_FIRST)).not.toBeInTheDocument();
  });

  it('the handoff names only a fixed confirmation: no account id, request id, capability or credential', async () => {
    const set = vi.spyOn(deletionConfirmationHandoff, 'set');
    const owner = h.session!.user.id;
    const bearer = h.session!.access_token;
    renderApp();
    await completeDeletion();
    await screen.findByText(DELETED);
    expect(set.mock.calls).toEqual([['deleted']]);
    const handed = JSON.stringify(set.mock.calls);
    for (const secret of [owner, bearer, requestId, key]) expect(handed).not.toContain(secret);
    set.mockRestore();
  });

  it('control: no handoff and no confirmation when the deletion is not verified', async () => {
    executeReply = { outcome: 'pending', requestId, reason: 'ready', canRetry: false };
    const set = vi.spyOn(deletionConfirmationHandoff, 'set');
    renderApp();
    await completeDeletion();
    await screen.findByText(/still pending|could not verify/i);
    expect(set).not.toHaveBeenCalled();
    expect(signOutCalls).not.toHaveBeenCalled();
    expect(screen.queryByText(DELETED)).not.toBeInTheDocument();
    set.mockRestore();
  });

  it('control: leaving the deletion page ends the handoff; a later signed-out visit shows no stale confirmation', async () => {
    renderApp();
    await completeDeletion();
    await screen.findByText(DELETED);
    await act(async () => { goTo?.('/'); });
    await screen.findByText('home page');
    expect(deletionConfirmationHandoff.peek()).toBeNull();
    await act(async () => { goTo?.('/account/delete'); });
    expect(await screen.findByText(SIGN_IN_FIRST)).toBeInTheDocument();
    expect(screen.queryByText(DELETED)).not.toBeInTheDocument();
  });

  it('control: a new sign-in after the deletion never inherits the confirmation', async () => {
    renderApp();
    await completeDeletion();
    await screen.findByText(DELETED);
    await switchAccount(`22222222-2222-4222-8222-${String(sequence).padStart(12, '0')}`);
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in'));
    await screen.findByRole('button', { name: 'Complete permanent account deletion' }, { timeout: 5_000 });
    expect(screen.queryByText(DELETED)).not.toBeInTheDocument();
    expect(deletionConfirmationHandoff.peek()).toBeNull();
  });

  it('control: a step-6 finish that resolves after the user left the page sets no handoff and shows nothing later', async () => {
    let finish!: (reply: unknown) => void;
    const lateExecute = new Promise<unknown>((resolve) => { finish = resolve; });
    const answer = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => {
      if (JSON.parse(String(options?.body)).action === 'completion_execute') return Response.json(await lateExecute);
      return answer(url, options);
    });
    const set = vi.spyOn(deletionConfirmationHandoff, 'set');
    renderApp();
    await completeDeletion();
    await waitFor(() => expect(transport.mock.calls.some(([, o]) => JSON.parse(String(o?.body)).action === 'completion_execute')).toBe(true));
    await act(async () => { goTo?.('/'); });
    await screen.findByText('home page');
    await act(async () => { finish({ outcome: 'completed', requestId, accountDeleted: true, canRetry: false }); });
    expect(set).not.toHaveBeenCalled();
    expect(deletionConfirmationHandoff.peek()).toBeNull();
    expect(signOutCalls).not.toHaveBeenCalled();
    await act(async () => { goTo?.('/account/delete'); });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(DELETED)).not.toBeInTheDocument();
    set.mockRestore();
  });

  it('control: a confirm-path result that resolves after the user left the page sets no handoff and shows nothing later', async () => {
    h.token = 'c'.repeat(64);
    statusReply = { outcome: 'not_pending', destructiveEnabled: false };
    let finish!: (reply: unknown) => void;
    const lateConfirm = new Promise<unknown>((resolve) => { finish = resolve; });
    const client = h.client as { functions: { invoke: ReturnType<typeof vi.fn> } };
    const answer = client.functions.invoke.getMockImplementation()!;
    client.functions.invoke.mockImplementation(async (name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'confirm') return { data: await lateConfirm, error: null };
      return answer(name, options);
    });
    const set = vi.spyOn(deletionConfirmationHandoff, 'set');
    renderApp();
    fireEvent.click(await screen.findByRole('checkbox', { name: /I understand this is permanent/ }, { timeout: 5_000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await waitFor(() => expect(client.functions.invoke.mock.calls.some(([, o]) => o.body.action === 'confirm')).toBe(true));
    await act(async () => { goTo?.('/'); });
    await screen.findByText('home page');
    await act(async () => { finish({ outcome: 'deleted', accountDeleted: true, billingClosed: true, customerDeleted: true }); });
    expect(set).not.toHaveBeenCalled();
    expect(deletionConfirmationHandoff.peek()).toBeNull();
    expect(signOutCalls).not.toHaveBeenCalled();
    await act(async () => { goTo?.('/account/delete'); });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(DELETED_NOTICE)).not.toBeInTheDocument();
    set.mockRestore();
  });

  it('control: an account change still remounts the page and clears the previous account\'s private state', async () => {
    renderApp();
    const checkbox = await screen.findByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }, { timeout: 5_000 });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    await switchAccount(`33333333-3333-4333-8333-${String(sequence).padStart(12, '0')}`);
    const fresh = await screen.findByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }, { timeout: 5_000 });
    expect(fresh).not.toBe(checkbox);
    expect(fresh).not.toBeChecked();
  });
});
