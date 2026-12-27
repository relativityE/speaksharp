import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AccountDeletionPage from '../AccountDeletionPage';
import { completionCapabilities } from '@/services/accountCompletionStatus';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(), signOut: vi.fn(async () => {}), token: null as string | null,
  user: { id: 'owner' } as { id: string } | null, clear: vi.fn(), session: vi.fn(), status: null as unknown,
  rpc: vi.fn(),
}));
vi.mock('@/contexts/AuthProvider', () => ({
  useAuthProvider: () => ({ user: mocks.user, loading: false, signOut: mocks.signOut }),
}));
vi.mock('@/lib/supabaseClient', () => ({ getSupabaseClient: () => ({
  auth: { getSession: mocks.session },
  rpc: mocks.rpc,
  functions: { invoke: (name: string, options: { body: { action: string } }) => options.body.action === 'status'
    ? Promise.resolve({ data: mocks.status ?? { outcome: 'not_pending', destructiveEnabled: false }, error: null })
    : mocks.invoke(name, options) },
}) }));
vi.mock('@/services/accountDeletionVerification', () => ({
  accountDeletionToken: () => mocks.token, clearAccountDeletionToken: mocks.clear,
  consumeAccountDeletionToken: (expected: string) => {
    if (mocks.token !== expected) return false;
    mocks.clear();
    return true;
  },
}));
const mount = async () => {
  const view = render(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
  await waitFor(() => expect(within(view.container).queryByText('Checking your account deletion status…')).not.toBeInTheDocument());
  return view;
};
const secret = 'a'.repeat(64);
const done = { outcome: 'deleted', accountDeleted: true, billingClosed: true, customerDeleted: true };
let ownerSequence = 0;

beforeEach(() => {
  vi.clearAllMocks(); mocks.token = null; mocks.user = { id: `owner-${++ownerSequence}` };
  mocks.status = null;
  mocks.session.mockImplementation(async () => ({ data: { session: { user: mocks.user, access_token: 'test-only' } }, error: null }));
  mocks.clear.mockImplementation(() => { mocks.token = null; });
  mocks.invoke.mockResolvedValue({ data: { outcome: 'email_requested' }, error: null });
});

describe('explicit pending completion — real page and effect/status transports', () => {
  const requestId = '44444444-4444-4444-8444-444444444444';
  const key = 'b'.repeat(64);
  const pending = { outcome: 'pending', requestId, phase: 'pending', destructiveEnabled: false, checkoutPending: 0 };
  const completed = { outcome: 'completed', requestId, accountDeleted: true, canRetry: false };
  const effects = () => transport.mock.calls.filter(([, options]) => JSON.parse(String(options?.body)).action === 'completion_execute');
  const transport = vi.fn<typeof fetch>();
  let readReply: unknown;
  beforeEach(() => {
    mocks.user = { id: `11111111-1111-4111-8111-${String(ownerSequence).padStart(12, '0')}` };
    mocks.status = pending;
    completionCapabilities.clear();
    readReply = { outcome: 'pending', requestId, reason: 'ready', canRetry: false };
    transport.mockReset();
    transport.mockImplementation(async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === 'completion_status_issue') return Response.json({ outcome: 'status_capability', requestId, token: key, expiresAt: Date.now() + 60_000 });
      if (body.action === 'completion_status_ack') return Response.json({ outcome: 'status_acknowledged', requestId });
      if (body.action === 'completion_status_read') return Response.json(readReply);
      if (body.action === 'completion_execute') return Response.json(completed);
      throw new Error('unexpected synthetic transport call');
    });
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    vi.stubGlobal('fetch', transport);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); completionCapabilities.clear(); });
  const renderPage = (ready?: () => boolean) => render(<MemoryRouter><AccountDeletionPage completionReadiness={ready} /></MemoryRouter>);
  const confirmCompletion = async () => {
    const button = await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }));
    fireEvent.click(button);
  };
  it('J1.f: an unsaved recording holding up deletion can be discarded, then deletion continues', async () => {
    readReply = { outcome: 'pending', requestId, reason: 'save_unsettled', canRetry: false };
    mocks.rpc.mockImplementation(async (name: string) => {
      expect(name).toBe('discard_unsaved_recordings_for_closure_v1');
      readReply = { outcome: 'pending', requestId, reason: 'ready', canRetry: false };
      return { data: { discarded: 1, outcome: 'discarded_not_saved' }, error: null };
    });
    renderPage();
    await screen.findByText(/A practice session is still being saved/);
    expect(screen.getByText(/may not have been saved and is holding up deletion/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved recording' }));
    await screen.findByText(/Earlier work is settled/);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Discard unsaved recording' })).not.toBeInTheDocument();
    expect(effects()).toHaveLength(0);
  });
  it('J1.f: a recording still in progress elsewhere is not discarded and says so', async () => {
    readReply = { outcome: 'pending', requestId, reason: 'save_unsettled', canRetry: false };
    mocks.rpc.mockResolvedValue({ data: { discarded: 0, reason: 'recording_live' }, error: null });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Discard unsaved recording' }));
    await screen.findByText('A recording is still in progress on another tab or device. Stop it, then try again.');
    expect(screen.getByText(/A practice session is still being saved/)).toBeInTheDocument();
  });
  it('default unavailable cannot become ready from a status reason, legacy flag or secured capability', async () => {
    renderPage();
    await screen.findByText(/Earlier work is settled/);
    expect(completionCapabilities.get(mocks.user!.id, requestId, Date.now())?.acknowledged).toBe(true);
    expect(screen.queryByRole('button', { name: 'Complete permanent account deletion' })).not.toBeInTheDocument();
    expect(effects()).toHaveLength(0);
  });
  // J1.f / J7.d fail closed: readiness is asked about exactly this owner and this pending request, and only a literal
  // `true` for that pair counts. Each case answers "ready" for something else, so the secured, settled read alone is all
  // the page has; the exact-pair control below proves the same page does offer completion when readiness matches.
  const readinessCalls: Array<[string, string]> = [];
  const renderWithReadiness = (answer: (ownerId: string, requestId: string) => unknown) => render(<MemoryRouter>
    <AccountDeletionPage completionReadiness={(ownerId, id) => {
      readinessCalls.push([ownerId, id]);
      return answer(ownerId, id) as boolean;
    }} />
  </MemoryRouter>);
  it.each([
    ['stale: ready for an earlier request of this owner', (ownerId: string, id: string) => ownerId === mocks.user!.id && id === '33333333-3333-4333-8333-333333333333'],
    ['wrong owner: ready for this request under another owner', (ownerId: string, id: string) => ownerId === '99999999-9999-4999-8999-999999999999' && id === requestId],
    ['truthy but not true for the exact pair', (ownerId: string, id: string) => (ownerId === mocks.user!.id && id === requestId ? 1 : false)],
    ['throws for the exact pair', (ownerId: string, id: string) => { if (ownerId === mocks.user!.id && id === requestId) throw new Error('readiness unavailable'); return true; }],
  ])('readiness that is %s cannot enable confirmation after a settled, secured read', async (_label, answer) => {
    readinessCalls.length = 0;
    renderWithReadiness(answer);
    await screen.findByText(/Earlier work is settled/);
    expect(completionCapabilities.get(mocks.user!.id, requestId, Date.now())?.acknowledged).toBe(true);
    expect(readinessCalls).toContainEqual([mocks.user!.id, requestId]);
    expect(readinessCalls.every(([ownerId, id]) => ownerId === mocks.user!.id && id === requestId)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Complete permanent account deletion' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' })).not.toBeInTheDocument();
    expect(effects()).toHaveLength(0);
  });
  it('control: readiness answering true for exactly this owner and request does offer confirmation', async () => {
    renderWithReadiness((ownerId, id) => ownerId === mocks.user!.id && id === requestId);
    const button = await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    expect(button).toBeDisabled();
    expect(effects()).toHaveLength(0);
  });
  it('secures status first, then sends one explicitly confirmed owner effect and shows verified completion', async () => {
    renderPage(() => true);
    await confirmCompletion();
    await screen.findByText('Your account has been deleted.');
    expect(screen.queryByText('Deleting your account is permanent. Your practice data and preferences will be removed.')).not.toBeInTheDocument();
    expect(effects()).toHaveLength(1);
    expect(transport.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).action)).toEqual([
      'completion_status_issue', 'completion_status_ack', 'completion_status_read', 'completion_execute',
    ]);
    const [url, options] = effects()[0];
    expect(url).toBe('https://test.supabase.co/functions/v1/account-closure/completion-execute');
    expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer test-only' } });
    expect(JSON.parse(String(options?.body))).toEqual({ action: 'completion_execute', requestId, confirmIrreversible: true });
    expect(String(options?.body)).not.toContain(key);
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });
  it('refuses readiness withdrawn during the owner-Auth await, without an effect call', async () => {
    let ready = true;
    renderPage(() => ready);
    await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    let finish!: (value: unknown) => void;
    mocks.session.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await confirmCompletion();
    ready = false;
    await act(async () => { finish({ data: { session: { user: mocks.user, access_token: 'test-only' } }, error: null }); });
    await screen.findByText(/We could not verify the deletion result/);
    expect(effects()).toHaveLength(0);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('a failed status acknowledgment never enables an effect even if the independent port is ready', async () => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_status_ack'
      ? Response.json({ outcome: 'unavailable', canRetry: false }, { status: 503 }) : original(url, options));
    renderPage(() => true);
    await screen.findByText(/Outstanding checkout operations: 0/);
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Complete permanent account deletion' })).not.toBeInTheDocument();
    expect(effects()).toHaveLength(0);
  });
  it('a stalled owner-Auth check has a bounded uncertain result and cannot dispatch later', async () => {
    renderPage(() => true);
    const button = await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    mocks.session.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }));
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(screen.getByText(/We could not verify the deletion result/)).toBeInTheDocument();
    await act(async () => { finish({ data: { session: { user: mocks.user, access_token: 'test-only' } }, error: null }); });
    expect(effects()).toHaveLength(0);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('an uncertain effect cannot be replayed by remounting the page', async () => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => {
      if (JSON.parse(String(options?.body)).action === 'completion_execute') throw new Error('unknown outcome');
      return original(url, options);
    });
    const first = renderPage(() => true);
    await confirmCompletion();
    await screen.findByText(/We could not verify the deletion result/);
    first.unmount();
    renderPage(() => true);
    await screen.findByText(/We could not verify the deletion result/);
    expect(screen.queryByRole('button', { name: 'Complete permanent account deletion' })).not.toBeInTheDocument();
    expect(effects()).toHaveLength(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('late owner-A completion cannot display for B or sign B out', async () => {
    const original = transport.getMockImplementation()!;
    let finish!: (value: Response) => void;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_execute'
      ? new Promise(resolve => { finish = resolve; }) : original(url, options));
    const view = renderPage(() => true);
    await confirmCompletion();
    await waitFor(() => expect(effects()).toHaveLength(1));
    mocks.user = { id: '99999999-9999-4999-8999-999999999999' };
    mocks.status = { outcome: 'not_pending', destructiveEnabled: false };
    view.rerender(<MemoryRouter><AccountDeletionPage completionReadiness={() => true} /></MemoryRouter>);
    await act(async () => { finish(Response.json(completed)); });
    expect(screen.queryByText('Your account has been deleted.')).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(effects()).toHaveLength(1);
  });
  it('after sign-out an uncertain effect recovers by capability-only status, with no second effect or Auth lookup', async () => {
    const original = transport.getMockImplementation()!;
    let finish!: (value: Response) => void;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_execute'
      ? new Promise(resolve => { finish = resolve; }) : original(url, options));
    const view = renderPage(() => true);
    await confirmCompletion();
    await waitFor(() => expect(effects()).toHaveLength(1));
    mocks.user = null;
    view.rerender(<MemoryRouter><AccountDeletionPage completionReadiness={() => true} /></MemoryRouter>);
    await act(async () => { finish(Response.json(completed)); });
    await screen.findByText(/We could not verify the deletion result/);
    readReply = completed;
    const authCalls = mocks.session.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    await screen.findByText('Your account has been deleted.');
    expect(mocks.session).toHaveBeenCalledTimes(authCalls);
    expect(effects()).toHaveLength(1);
    const options = transport.mock.calls[transport.mock.calls.length - 1][1];
    expect(options?.headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(String(options?.body))).toEqual({ action: 'completion_status_read', requestId, token: key });
  });
  it.each([false, true])('a lost effect response recovers without live Auth; interim unavailable=%s', async (unavailableFirst) => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_execute'
      ? Promise.reject(new Error('response lost after account deletion')) : original(url, options));
    renderPage(() => true);
    await confirmCompletion();
    await screen.findByText(/We could not verify the deletion result/);
    const ownerId = mocks.user!.id;
    mocks.session.mockResolvedValue({ data: { session: null }, error: new Error('Auth user no longer exists') });
    const authCalls = mocks.session.mock.calls.length;
    if (unavailableFirst) {
      readReply = { outcome: 'unavailable', canRetry: false };
      fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    }
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(unavailableFirst ? 5 : 4));
    expect(completionCapabilities.get(ownerId, requestId, Date.now())?.acknowledged).toBe(true);
    readReply = completed;
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    await screen.findByText('Your account has been deleted.');
    expect(mocks.session).toHaveBeenCalledTimes(authCalls);
    expect(effects()).toHaveLength(1);
    expect(completionCapabilities.get(ownerId, requestId, Date.now())?.acknowledged).toBe(true);
    const options = transport.mock.calls[transport.mock.calls.length - 1][1];
    expect(options?.headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(String(options?.body))).toEqual({ action: 'completion_status_read', requestId, token: key });
  });
  it.each([
    ['processing', false], ['processing', true],
    ['verification_pending', false], ['verification_pending', true],
  ] as const)('a fresh %s read supersedes the effect pending notice; signed out=%s', async (outcome, signedOut) => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_execute'
      ? Response.json({ outcome: 'pending', requestId, canRetry: false }, { status: 202 }) : original(url, options));
    const view = renderPage(() => true);
    await confirmCompletion();
    await screen.findByText(/Your deletion request is still pending/);
    if (signedOut) {
      mocks.user = null;
      view.rerender(<MemoryRouter><AccountDeletionPage completionReadiness={() => true} /></MemoryRouter>);
    }
    const authCalls = mocks.session.mock.calls.length;
    readReply = outcome === 'processing' ? { outcome, requestId, canRetry: false }
      : { outcome, requestId, canRetry: false, reason: 'auth_unknown' };
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    await screen.findByText(outcome === 'processing' ? /Your account is being deleted/ : /We cannot confirm the result of your deletion yet/);
    expect(screen.queryByText(/Your deletion request is still pending/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Complete permanent account deletion' })).not.toBeInTheDocument();
    expect(mocks.session).toHaveBeenCalledTimes(authCalls);
    expect(effects()).toHaveLength(1);
  });
});

describe('deletion confirmation UI — real component, mocked provider boundary', () => {
  it('remounting during confirmation blocks a second confirmation and a new email request', async () => {
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const first = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    first.unmount();
    await mount();
    try {
      expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
      expect(screen.getByText(/confirmation is pending/i)).toBeInTheDocument();
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { finish({ data: null, error: new Error('connection lost') }); });
    }
    expect(screen.getByText(/could not verify the deletion result/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('an uncertain confirmation remains blocked after leaving and returning to the page', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: null, error: new Error('connection lost') });
    const first = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/could not verify the deletion result/);
    first.unmount();
    await mount();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(screen.getByText(/could not verify the deletion result/)).toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('a second mounted deletion form cannot replay a token consumed by the first form', async () => {
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await mount();
    await mount();
    screen.getAllByRole('checkbox').forEach((checkbox) => fireEvent.click(checkbox));
    const buttons = screen.getAllByRole('button', { name: 'Permanently delete my account' });
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.token).toBeNull();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    await act(async () => { finish({ data: null, error: new Error('connection lost') }); });
    expect(screen.getAllByText(/could not verify the deletion result/)).toHaveLength(2);
  });
  it('verified non-deletion permits a fresh explicit email request after remount, never token replay', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValueOnce({ data: {
      outcome: 'refused', accountDeleted: false, billingClosed: false, customerDeleted: false,
    }, error: null }).mockResolvedValueOnce({ data: { outcome: 'email_requested' }, error: null });
    const first = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/Verification was refused or expired/);
    first.unmount();
    await mount();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Permanently delete my account' })).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/Check your account email/);
    expect(screen.queryByText(/Verification was refused or expired/)).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.invoke).toHaveBeenLastCalledWith('account-closure', { body: { action: 'request' } });
  });
  it('a completed confirmation remains completed after remount without a second sign-out or request', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: done, error: null });
    const first = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/Your account has been deleted/);
    first.unmount();
    await mount();
    expect(screen.getByText(/Your account has been deleted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['refused with deletion', { ...done, outcome: 'refused' }],
    ['deleted without closed billing', { ...done, outcome: 'incomplete', billingClosed: false }],
    ['customer deleted before billing closed', { ...done, outcome: 'incomplete', accountDeleted: false, billingClosed: false }],
  ])('contradictory %s stays unverified for both successful and SDK error responses', async (_label, data) => {
    for (const transport of ['success', 'SDK error']) {
      mocks.user = { id: `owner-${++ownerSequence}` };
      mocks.token = secret;
      mocks.invoke.mockResolvedValue(transport === 'success'
        ? { data, error: null }
        : { data: null, error: { context: new Response(JSON.stringify(data), { status: 409 }) } });
      const view = await mount();
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
      await screen.findByText(/could not verify the deletion result/);
      expect(screen.queryByText(/Your account has been deleted/)).not.toBeInTheDocument();
      expect(screen.queryByText(/your account has not been deleted/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
      expect(mocks.signOut).not.toHaveBeenCalled();
      view.unmount();
    }
  });
  it('a pending confirmation cannot be submitted twice and an uncertain result offers no replay', async () => {
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    expect(screen.getByText(/confirmation is pending/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(mocks.token).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Your account has been deleted/)).not.toBeInTheDocument();
    await act(async () => { finish({ data: { ...done, outcome: 'verification_pending', accountDeleted: null }, error: null }); });
    expect(screen.getByText(/It may already have happened/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('email-request failure retries only on an explicit click and clears the old error after success', async () => {
    mocks.invoke.mockRejectedValueOnce(new Error('request lost'))
      .mockResolvedValueOnce({ data: { outcome: 'email_requested' }, error: null });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/could not send a verification link/);
    const retry = screen.getByRole('button', { name: 'Email me a verification link' });
    expect(retry).toBeEnabled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Check your account email/)).not.toBeInTheDocument();
    fireEvent.click(retry);
    await screen.findByText(/Check your account email/);
    expect(screen.queryByText(/could not send a verification link/)).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.invoke).toHaveBeenLastCalledWith('account-closure', { body: { action: 'request' } });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('verified token refusal consumes confirmation and requires a new explicit email request', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({
      outcome: 'refused', accountDeleted: false, billingClosed: false, customerDeleted: false,
    }), { status: 403 }) } });
    await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/Verification was refused or expired/);
    expect(screen.getByRole('button', { name: 'Email me a verification link' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Permanently delete my account' })).not.toBeInTheDocument();
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('an expired auth response without a verified deletion result never claims success or offers blind retry', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(
      JSON.stringify({ error: 'JWT expired' }), { status: 401 },
    ) } });
    await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/could not verify the deletion result/);
    expect(screen.queryByText(/Your account has been deleted/)).not.toBeInTheDocument();
    expect(screen.queryByText(/your account has not been deleted/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.clear).toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('auth expiry while an email request is pending retires its late result and shows sign-in', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    mocks.user = null;
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    await act(async () => { finish({ data: { outcome: 'email_requested' }, error: null }); });
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText(/Check your account email/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('returning to the same account cannot revive a retired confirmation', async () => {
    const owner = mocks.user;
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    mocks.user = { id: 'different-account' };
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    mocks.user = owner;
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    await act(async () => { finish({ data: done, error: null }); });
    expect(screen.getByText(/could not verify the deletion result/)).toBeInTheDocument();
    expect(screen.queryByText(/Your account has been deleted/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it.each(['success', 'error'])('a retired email-request %s cannot publish a result after an account round trip', async (outcome) => {
    const owner = mocks.user;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    mocks.user = { id: 'different-account' };
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    mocks.user = owner;
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    await act(async () => { finish(outcome === 'success'
      ? { data: { outcome: 'email_requested' }, error: null }
      : { data: null, error: new Error('request result unavailable') }); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a verification link' })).toBeEnabled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('an old-account confirmation cannot report completion or sign out a newly signed-in account', async () => {
    const owner = mocks.user;
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    mocks.user = { id: 'different-account' };
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    await act(async () => { finish({ data: done, error: null }); });
    expect(screen.queryByText(/could not verify the deletion result/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Your account has been deleted/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Email me a verification link' })).toBeEnabled();
    mocks.user = owner;
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    expect(screen.getByText(/could not verify the deletion result/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('a late confirmation after leaving the page cannot sign out a later session', async () => {
    mocks.token = secret;
    let finish: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const view = await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    view.unmount();
    await act(async () => { finish({ data: done, error: null }); });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it.each(['success body', 'SDK error context'])('a request-only result during confirmation stays unverified (%s)', async (transport) => {
    mocks.token = secret;
    const data = { outcome: 'email_requested' };
    mocks.invoke.mockResolvedValue(transport === 'success body'
      ? { data, error: null }
      : { data: null, error: { context: new Response(JSON.stringify(data), { status: 409 }) } });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/could not verify the deletion result/);
    expect(screen.queryByText(/your account has not been deleted/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Check your account email/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.clear).toHaveBeenCalled();
  });
  it('unknown auth outcome warns deletion may have happened and offers no blind retry/link', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: { ...done, outcome: 'verification_pending', accountDeleted: null }, error: null });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/It may already have happened/);
    expect(screen.queryByText(/your account has not been deleted/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('states irreversible loss, no refund and retained exceptions before offering verification', async () => {
    await mount();
    expect(screen.getByText(/forfeits remaining paid time without a refund/)).toBeInTheDocument();
    expect(screen.getByText(/trial email is retained to prevent repeat trials/)).toBeInTheDocument();
    expect(screen.getByText(/Cancelling membership never schedules account deletion/)).toBeInTheDocument();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
  it('requests an email only, never deletion', async () => {
    await mount(); fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/Check your account email/);
    expect(mocks.invoke).toHaveBeenCalledWith('account-closure', { body: { action: 'request' } });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('email failure never claims a link was sent', async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: new Error('unavailable') });
    await mount(); fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/could not send a verification link/);
    expect(screen.queryByText(/Check your account email/)).not.toBeInTheDocument();
  });
  it('opening the emailed page neither invokes deletion nor bypasses explicit acknowledgement', async () => {
    mocks.token = secret; await mount();
    const button = screen.getByRole('button', { name: 'Permanently delete my account' });
    expect(button).toBeDisabled(); fireEvent.click(button);
    expect(mocks.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    mocks.invoke.mockResolvedValue({ data: done, error: null });
    fireEvent.click(button);
    await screen.findByText(/Your account has been deleted/);
    expect(mocks.invoke).toHaveBeenCalledWith('account-closure', { body: { action: 'confirm', token: secret, confirmIrreversible: true } });
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.clear).toHaveBeenCalledTimes(1);
  });
  it('suppresses duplicate clicks while an action is pending', async () => {
    let resolve: (value: unknown) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise((r) => { resolve = r; }));
    await mount(); const button = screen.getByRole('button', { name: 'Email me a verification link' });
    fireEvent.click(button); fireEvent.click(button);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    resolve({ data: { outcome: 'email_requested' }, error: null });
    await screen.findByText(/Check your account email/);
  });
  it('partial billing closure remains distinct from account deletion, including non-2xx SDK responses', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({
      outcome: 'incomplete', accountDeleted: false, billingClosed: true, customerDeleted: true,
    }), { status: 409 }) } });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/Billing is closed, but your account has not been deleted/);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it('unreadable or inconsistent result is unverified, never completion or automatic retry', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: { ...done, billingClosed: false }, error: null });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/could not verify the deletion result/);
    expect(mocks.signOut).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));
  });
  it('an account already deleted with incomplete residue proof is disclosed and signed out', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: { ...done, outcome: 'incomplete' }, error: null });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/complete cleanup could not be verified/);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
  it('verified deletion without a prior Stripe customer remains a valid completed outcome', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: { ...done, customerDeleted: false }, error: null });
    await mount(); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/Your account has been deleted/);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/could not verify the deletion result/)).not.toBeInTheDocument();
  });
  it('unsigned users cannot request verification or delete', async () => {
    mocks.user = null; mocks.token = secret; await mount();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Permanently delete|Email me/ })).not.toBeInTheDocument();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe('J1.f/J7.d step 6: the server readiness decision (no injected readiness)', () => {
  const requestId = '55555555-5555-4555-8555-555555555555';
  const key = 'c'.repeat(64);
  const pending = { outcome: 'pending', requestId, phase: 'pending', destructiveEnabled: false, checkoutPending: 0 };
  const transport = vi.fn<typeof fetch>();
  const calls = (action: string) => transport.mock.calls.filter(([, o]) => JSON.parse(String(o?.body)).action === action);
  let decision: unknown;
  beforeEach(() => {
    mocks.user = { id: `11111111-1111-4111-8111-${String(ownerSequence).padStart(12, '0')}` };
    mocks.status = pending;
    completionCapabilities.clear();
    decision = { outcome: 'execution_ready', requestId, expiresAt: Date.now() + 30_000 };
    transport.mockReset();
    transport.mockImplementation(async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      if (body.action === 'completion_status_issue') return Response.json({ outcome: 'status_capability', requestId, token: key, expiresAt: Date.now() + 600_000 });
      if (body.action === 'completion_status_ack') return Response.json({ outcome: 'status_acknowledged', requestId });
      if (body.action === 'completion_status_read') return Response.json({ outcome: 'pending', requestId, reason: 'ready', canRetry: false });
      if (body.action === 'completion_readiness') return Response.json(decision);
      if (body.action === 'completion_execute') return Response.json({ outcome: 'completed', requestId, accountDeleted: true, canRetry: false });
      throw new Error('unexpected synthetic transport call');
    });
    vi.stubEnv('VITE_SUPABASE_URL', 'https://test.supabase.co');
    vi.stubGlobal('fetch', transport);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); completionCapabilities.clear(); });
  const page = () => render(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
  const button = () => screen.queryByRole('button', { name: 'Complete permanent account deletion' });

  it('offers the effect only on the server decision, asked with the held token and the live owner bearer', async () => {
    page();
    expect(await screen.findByRole('button', { name: 'Complete permanent account deletion' })).toBeInTheDocument();
    const [ask] = calls('completion_readiness');
    expect(JSON.parse(String(ask[1]?.body))).toEqual({ action: 'completion_readiness', requestId, token: key });
    expect(new Headers(ask[1]?.headers).get('Authorization')).toBe('Bearer test-only');
    expect(calls('completion_status_issue')).toHaveLength(1); // readiness never issues a capability
    fireEvent.click(screen.getByRole('checkbox', { name: 'I confirm permanent account deletion now, with no refund.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete permanent account deletion' }));
    await screen.findByText('Your account has been deleted.');
    expect(calls('completion_execute')).toHaveLength(1);
  });
  it.each([
    ['unavailable', { outcome: 'unavailable', canRetry: false }],
    ['another request', { outcome: 'execution_ready', requestId: '66666666-6666-4666-8666-666666666666', expiresAt: Date.now() + 30_000 }],
    ['an expired deadline', { outcome: 'execution_ready', requestId, expiresAt: 1 }],
    ['an extra field', { outcome: 'execution_ready', requestId, expiresAt: Date.now() + 30_000, token: 'c'.repeat(64) }],
  ])('a decision of %s never offers the effect', async (_label, reply) => {
    decision = reply;
    page();
    await waitFor(() => expect(calls('completion_readiness').length).toBeGreaterThan(0));
    await screen.findByText(/Earlier work is settled/);
    expect(button()).not.toBeInTheDocument();
    expect(calls('completion_execute')).toHaveLength(0);
  });
  it('a pending/ready status without a server decision (readiness route failing) never offers the effect', async () => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => JSON.parse(String(options?.body)).action === 'completion_readiness'
      ? Promise.reject(new Error('readiness unavailable')) : original(url, options));
    page();
    await waitFor(() => expect(calls('completion_readiness').length).toBeGreaterThan(0));
    expect(button()).not.toBeInTheDocument();
  });
  it('the decision expires: the effect is withdrawn at the deadline and a fresh decision is asked for', async () => {
    decision = { outcome: 'execution_ready', requestId, expiresAt: Date.now() + 1_500 };
    page();
    await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    decision = { outcome: 'unavailable', canRetry: false };
    await waitFor(() => expect(button()).not.toBeInTheDocument(), { timeout: 4_000 });
    expect(calls('completion_readiness').length).toBeGreaterThanOrEqual(2);
  });
  it('the deadline render and its effect straddling the deadline still withdraw the effect (no stranded expired offer)', async () => {
    // The expiry timer can wake a hair early relative to Date.now() (or its effect can run after the render crossed
    // the deadline). Model that: the first two clock reads after the expiry wake (the render) still see
    // just-before-deadline time, and the effect that follows sees the deadline passed.
    const realNow = Date.now.bind(Date);
    const realSetTimeout = globalThis.setTimeout;
    let skew = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (skew > 0 ? (skew--, realNow() - 50) : realNow()));
    vi.stubGlobal('setTimeout', ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) =>
      realSetTimeout((...args: unknown[]) => { if ((ms ?? 0) >= 1_000) skew = 2; fn(...args); }, ms, ...a)) as typeof setTimeout);
    decision = { outcome: 'execution_ready', requestId, expiresAt: realNow() + 1_500 };
    page();
    await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    decision = { outcome: 'unavailable', canRetry: false };
    await waitFor(() => expect(calls('completion_readiness').length).toBeGreaterThanOrEqual(2), { timeout: 4_000 });
    await waitFor(() => expect(button()).not.toBeInTheDocument(), { timeout: 1_000 });
  });
  it('another owner signing in drops the previous owner\'s decision', async () => {
    const view = page();
    await screen.findByRole('button', { name: 'Complete permanent account deletion' });
    mocks.user = { id: '99999999-9999-4999-8999-999999999999' };
    mocks.status = { outcome: 'not_pending', destructiveEnabled: false };
    view.rerender(<MemoryRouter><AccountDeletionPage /></MemoryRouter>);
    await waitFor(() => expect(button()).not.toBeInTheDocument());
    expect(calls('completion_execute')).toHaveLength(0);
  });
  it('a refresh during a pending readiness request starts fresh readiness work once the stale flight settles', async () => {
    const original = transport.getMockImplementation()!;
    let release!: () => void;
    let held = true;
    transport.mockImplementation(async (url, options) => {
      if (JSON.parse(String(options?.body)).action === 'completion_readiness' && held) {
        held = false;
        await new Promise<void>(resolve => { release = resolve; });
      }
      return original(url, options);
    });
    page();
    await waitFor(() => expect(calls('completion_readiness')).toHaveLength(1));
    // The user refreshes status while the first decision is still in flight: that decision becomes stale.
    fireEvent.click(await screen.findByRole('button', { name: 'Check deletion status' }));
    await act(async () => { release(); });
    // The stale answer is discarded, and fresh readiness work runs for the current generation.
    expect(await screen.findByRole('button', { name: 'Complete permanent account deletion' })).toBeInTheDocument();
    expect(calls('completion_readiness').length).toBeGreaterThanOrEqual(2);
  });
  it('a genuine unavailable decision is not retried in a loop (only a stale flight re-runs)', async () => {
    decision = { outcome: 'unavailable', canRetry: false };
    page();
    await waitFor(() => expect(calls('completion_readiness')).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(calls('completion_readiness')).toHaveLength(1);
    expect(button()).not.toBeInTheDocument();
  });
  it('a confirmation answered pending starts completion work only when the user checks status (the J1.f/J7.d path)', async () => {
    mocks.status = { outcome: 'not_pending', destructiveEnabled: false };
    mocks.token = 'a'.repeat(64);
    mocks.invoke.mockResolvedValue({ data: pending, error: null });
    page();
    fireEvent.click(await screen.findByLabelText('I understand this is permanent, ends my access now, and provides no refund.'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(/No deletion will be retried from this page/);
    mocks.status = pending;
    await new Promise(resolve => setTimeout(resolve, 300));
    // The confirmation's own pending answer secures no completion status and asks for no readiness by itself.
    expect(calls('completion_status_issue')).toHaveLength(0);
    expect(calls('completion_readiness')).toHaveLength(0);
    expect(button()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    expect(await screen.findByRole('button', { name: 'Complete permanent account deletion' })).toBeInTheDocument();
    expect(calls('completion_readiness').length).toBeGreaterThan(0);
  });
  it('a session for a different user is never used to ask for readiness', async () => {
    const original = transport.getMockImplementation()!;
    transport.mockImplementation(async (url, options) => {
      // The owner secured status normally; by the time readiness would be asked, the live session is someone else's.
      if (JSON.parse(String(options?.body)).action === 'completion_status_read') {
        mocks.session.mockImplementation(async () => ({ data: { session: { user: { id: '99999999-9999-4999-8999-999999999999' }, access_token: 'test-only' } }, error: null }));
      }
      return original(url, options);
    });
    page();
    await screen.findByText(/Earlier work is settled/);
    expect(calls('completion_readiness')).toHaveLength(0);
    expect(button()).not.toBeInTheDocument();
  });
});

describe('deletion not available yet (server admission refused; nothing was written)', () => {
  const UNAVAILABLE = "Account deletion isn't available yet. Your account has not been changed.";
  it('a request answered unavailable says so and offers no link request or confirmation', async () => {
    mocks.invoke.mockResolvedValue({ data: { outcome: 'unavailable', accountDeleted: false }, error: null });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(UNAVAILABLE);
    expect(screen.queryByRole('button', { name: 'Email me a verification link' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Check your account email/)).not.toBeInTheDocument();
    expect(screen.queryByText(/We could not send a verification link/)).not.toBeInTheDocument();
    expect(screen.queryByText(/use Share Feedback/i)).not.toBeInTheDocument();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('a confirmation answered unavailable says so once, with no confirmation control and no sign-out', async () => {
    mocks.token = secret;
    mocks.invoke.mockResolvedValue({ data: { outcome: 'unavailable', accountDeleted: false }, error: null });
    await mount();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Permanently delete my account' }));
    await screen.findByText(UNAVAILABLE);
    expect(screen.getAllByText(UNAVAILABLE)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Permanently delete my account' })).not.toBeInTheDocument();
    expect(screen.queryByText(/We could not verify the deletion result/)).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
  it('control: a transport failure is still an error, not the unavailable state', async () => {
    mocks.invoke.mockResolvedValue({ data: null, error: new Error('503') });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/We could not send a verification link/);
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });
  it('control: an unavailable reply without accountDeleted:false is unverified, not the unavailable state', async () => {
    mocks.invoke.mockResolvedValue({ data: { outcome: 'unavailable' }, error: null });
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Email me a verification link' }));
    await screen.findByText(/We could not send a verification link/);
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });
});
