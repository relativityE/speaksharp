// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { handleClosureRequest, type ClosureRequestDependencies } from '../../backend/supabase/functions/_shared/accountClosureRequest';

const secret = 'a'.repeat(64);
const hash = 'b'.repeat(64);
const PENDING: unknown = { requestId: '20000000-0000-4000-8000-000000000002', phase: 'pending', destructiveEnabled: false, checkoutPending: 0 };
function fixture() {
  const deps: ClosureRequestDependencies = {
    authenticate: vi.fn(async () => ({ id: 'owner', email: 'verified@example.test' })),
    siteUrl: 'https://example.test', randomToken: () => secret, hashToken: vi.fn(async () => hash),
    issue: vi.fn(async (): Promise<'issued' | 'busy' | 'unavailable'> => 'issued'), revoke: vi.fn(async () => {}), sendLink: vi.fn(async () => {}),
    pending: { confirm: vi.fn(async () => PENDING), status: vi.fn(async (): Promise<unknown> => null) },
  };
  const request = (body: unknown, method = 'POST') => new Request('https://example.test/function', {
    method, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
  return { deps, request };
}

describe('account-closure authenticated request/confirmation contract', () => {
  it('issues only a hash, mails only the authenticated email, and never returns the secret', async () => {
    const { deps, request } = fixture();
    const response = await handleClosureRequest(request({ action: 'request', email: 'attacker@example.test', userId: 'other', redirect: 'https://evil.test' }), deps);
    expect(response.status).toBe(200);
    expect(deps.issue).toHaveBeenCalledWith('owner', hash);
    expect(deps.sendLink).toHaveBeenCalledWith('verified@example.test', `https://example.test/account/delete?account_deletion_token=${secret}`);
    expect(await response.text()).not.toContain(secret);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('failed email delivery revokes exactly the issued token and reports no success', async () => {
    const { deps, request } = fixture();
    vi.mocked(deps.sendLink).mockRejectedValue(new Error('provider secret'));
    const response = await handleClosureRequest(request({ action: 'request' }), deps);
    expect(response.status).toBe(503);
    expect(deps.revoke).toHaveBeenCalledWith('owner', hash);
    expect(await response.text()).not.toContain('provider secret');
  });
  it('rate-limit/busy denial never sends another link', async () => {
    const { deps, request } = fixture();
    vi.mocked(deps.issue).mockResolvedValue('busy');
    expect((await handleClosureRequest(request({ action: 'request' }), deps)).status).toBe(429);
    expect(deps.sendLink).not.toHaveBeenCalled();
  });
  it.each(['http://example.test', 'https://user:pass@example.test', 'https://example.test/path', 'https://example.test?next=evil'])('rejects unsafe configured redirect %s', async (siteUrl) => {
    const { deps, request } = fixture();
    deps.siteUrl = siteUrl;
    expect((await handleClosureRequest(request({ action: 'request' }), deps)).status).toBe(503);
    expect(deps.issue).not.toHaveBeenCalled();
    expect(deps.sendLink).not.toHaveBeenCalled();
  });
  it('a loopback http app origin is accepted only when this function runs on a verified local disposable stack', async () => {
    for (const [local, siteUrl, ok] of [[true, 'http://localhost:5173', true], [true, 'http://127.0.0.1:5173', true],
      [undefined, 'http://localhost:5173', false], [false, 'http://localhost:5173', false], [true, 'http://example.test', false],
      [true, 'http://localhost.example.test', false], [true, 'http://localhost:5173/path', false], [true, 'https://example.test', true]] as const) {
      const { deps, request } = fixture();
      deps.siteUrl = siteUrl; deps.localDisposableStack = local;
      const status = (await handleClosureRequest(request({ action: 'request' }), deps)).status;
      const redirect = vi.mocked(deps.sendLink).mock.calls[0]?.[1] ?? null;
      expect({ local, siteUrl, refused: status === 503, redirectedToSite: typeof redirect === 'string' && redirect.startsWith(`${siteUrl}/account/delete?account_deletion_token=`) })
        .toEqual({ local, siteUrl, refused: !ok, redirectedToSite: ok });
    }
  });
  it('anonymous requests have no mail or deletion side effects', async () => {
    const { deps, request } = fixture();
    vi.mocked(deps.authenticate).mockResolvedValue(null);
    expect((await handleClosureRequest(request({ action: 'request' }), deps)).status).toBe(401);
    expect(deps.issue).not.toHaveBeenCalled();
    expect(deps.pending.confirm).not.toHaveBeenCalled();
  });
  it('opening a GET link never consumes a proof or deletes anything', async () => {
    const { deps, request } = fixture();
    expect((await handleClosureRequest(request(null, 'GET'), deps)).status).toBe(405);
    expect(deps.authenticate).not.toHaveBeenCalled();
    expect(deps.pending.confirm).not.toHaveBeenCalled();
  });
  it('an oversized undeclared body is refused before issuing tokens or deleting', async () => {
    const { deps, request } = fixture();
    expect((await handleClosureRequest(request({ action: 'request', padding: 'x'.repeat(5000) }), deps)).status).toBe(413);
    expect(deps.issue).not.toHaveBeenCalled();
    expect(deps.pending.confirm).not.toHaveBeenCalled();
  });
  it('malformed JSON is a bounded validation error', async () => {
    const { deps } = fixture();
    expect((await handleClosureRequest(new Request('https://example.test', { method: 'POST', body: '{' }), deps)).status).toBe(400);
    expect(deps.issue).not.toHaveBeenCalled();
  });
  // One distinct name per case: execution evidence refuses a collection with duplicate test names.
  it.each([['no action', {}], ['no irreversible confirmation', { action: 'confirm', token: secret }],
    ['a malformed token', { action: 'confirm', token: 'bad', confirmIrreversible: true }]] as const)('requires explicit confirmation and a valid token (%s)', async (_case, body) => {
    const { deps, request } = fixture();
    expect((await handleClosureRequest(request(body), deps)).status).toBe(400);
    expect(deps.pending.confirm).not.toHaveBeenCalled();
  });
  it('confirmation binds to authenticated identity, never caller-supplied user ID, and only records the request', async () => {
    const { deps, request } = fixture();
    const response = await handleClosureRequest(request({ action: 'confirm', token: secret, confirmIrreversible: true, userId: 'other' }), deps);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ outcome: 'pending', destructiveEnabled: false });
    expect(deps.pending.confirm).toHaveBeenCalledWith('owner', hash);
  });
  it.each([undefined, {}, { requestId: 'bad', phase: 'pending', destructiveEnabled: false, checkoutPending: 1 },
    { requestId: '20000000-0000-4000-8000-000000000002', phase: 'pending', destructiveEnabled: true, checkoutPending: 0 },
    { requestId: '20000000-0000-4000-8000-000000000002', phase: 'pending', destructiveEnabled: false, checkoutPending: -1 },
    { requestId: '20000000-0000-4000-8000-000000000002', phase: 'pending', destructiveEnabled: false, checkoutPending: 0, token: 'private' },
  ])('unverified pending readback %j cannot imply deletion', async status => {
    const { deps, request } = fixture();
    deps.pending = { confirm: async () => status, status: async () => status };
    const response = await handleClosureRequest(request({ action: 'confirm', token: secret, confirmIrreversible: true }), deps);
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('private');
  });
  it('status is authenticated and never dispatches confirmation or accepts caller identity', async () => {
    const { deps, request } = fixture();
    deps.pending = { confirm: vi.fn(), status: vi.fn(async () => null) };
    const response = await handleClosureRequest(request({ action: 'status', userId: 'other' }), deps);
    expect(await response.json()).toEqual({ outcome: 'not_pending', destructiveEnabled: false });
    expect(deps.pending.status).toHaveBeenCalledWith(); expect(deps.pending.confirm).not.toHaveBeenCalled();
    vi.mocked(deps.authenticate).mockResolvedValue(null);
    expect((await handleClosureRequest(request({ action: 'status' }), deps)).status).toBe(401);
    expect(deps.pending.status).toHaveBeenCalledTimes(1);
  });
});
