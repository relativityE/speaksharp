import { assertEquals } from 'https://deno.land/std@0.168.0/testing/asserts.ts';
import { ACCOUNT_COMPLETION_ACTIVATION_PATH, handleAccountCompletionActivation, type ActivationPorts } from './accountClosureCompletionActivation.ts';
import type { CompletionBinding } from './accountClosureCompletionAdapter.ts';

const OPERATOR = 'synthetic-operator-credential', SCOPE = 'd'.repeat(64), ID = '30000000-0000-4000-8000-000000000003', CHALLENGE = '7'.repeat(64);
const binding: CompletionBinding = { projectId: 'fixture-project', environment: 'production', url: 'https://fixture-project.supabase.co', scopeDigest: SCOPE };
const request = (body: unknown = { activationId: ID, challenge: CHALLENGE }, init: { method?: string; path?: string; auth?: string | null } = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Request(`https://fixture-project.supabase.co${init.path ?? ACCOUNT_COMPLETION_ACTIVATION_PATH}`, {
    method: init.method ?? 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(text.length),
      ...(init.auth === null ? {} : { Authorization: init.auth ?? `Bearer ${OPERATOR}` }) },
    ...(init.method === 'GET' ? {} : { body: text }) });
};
function ports(over: Partial<ActivationPorts> & { reply?: unknown } = {}) {
  const calls: unknown[] = [];
  const p: ActivationPorts = {
    operatorCredential: () => OPERATOR, currentBinding: async () => binding, paymentsSetting: () => 'false',
    confirm: async args => { calls.push(args); return { data: 'reply' in over ? over.reply : { outcome: 'activated', activationId: ID }, error: null }; },
    ...over,
  };
  return { p, calls };
}

Deno.test('confirms with the worker\'s own scope; the caller cannot supply one', async () => {
  const { p, calls } = ports();
  const res = await handleAccountCompletionActivation(request({ activationId: ID, challenge: CHALLENGE }), binding, p);
  assertEquals(res.status, 200); assertEquals(res.headers.get('Cache-Control'), 'no-store');
  assertEquals(await res.json(), { outcome: 'activated', scopeDigest: SCOPE });
  assertEquals(calls, [{ p_activation_id: ID, p_challenge: CHALLENGE, p_scope_digest: SCOPE }]);
  // A body that tries to carry a scope (or anything else) is refused before any RPC.
  const extra = ports();
  assertEquals((await handleAccountCompletionActivation(request({ activationId: ID, challenge: CHALLENGE, scopeDigest: 'a'.repeat(64) }), binding, extra.p)).status, 400);
  assertEquals(extra.calls, []);
});
Deno.test('refuses unless PAYMENTS_ENABLED is exactly "false", before and after the RPC', async () => {
  for (const value of [undefined, 'true', 'False', ' false', '']) {
    const { p, calls } = ports({ paymentsSetting: () => value });
    assertEquals((await handleAccountCompletionActivation(request(), binding, p)).status, 503); assertEquals(calls, []);
  }
  let reads = 0; const flip = ports({ paymentsSetting: () => (++reads <= 1 ? 'false' : 'true') });
  assertEquals((await handleAccountCompletionActivation(request(), binding, flip.p)).status, 503);
});
Deno.test('refuses when the live runtime scope differs from the composed binding, or changes across the call', async () => {
  const other = ports({ currentBinding: async () => ({ ...binding, scopeDigest: 'a'.repeat(64) }) });
  assertEquals((await handleAccountCompletionActivation(request(), binding, other.p)).status, 503); assertEquals(other.calls, []);
  let n = 0; const drift = ports({ currentBinding: async () => (++n === 1 ? binding : { ...binding, scopeDigest: 'a'.repeat(64) }) });
  assertEquals((await handleAccountCompletionActivation(request(), binding, drift.p)).status, 503);
});
Deno.test('malformed, oversized, wrong-method and query requests refuse without an RPC', async () => {
  for (const req of [request({ activationId: 'x', challenge: CHALLENGE }), request({ activationId: ID, challenge: 'A'.repeat(64) }),
    request({ activationId: ID }), request('not json'), request([ID, CHALLENGE]), request(undefined, { method: 'GET' }),
    request({ activationId: ID, challenge: CHALLENGE, pad: 'x'.repeat(600) }),
    request(undefined, { path: `${ACCOUNT_COMPLETION_ACTIVATION_PATH}?challenge=${CHALLENGE}` })]) {
    const { p, calls } = ports();
    const status = (await handleAccountCompletionActivation(req, binding, p)).status;
    assertEquals([400, 413].includes(status), true); assertEquals(calls, []);
  }
});
Deno.test('passes SQL refusals through by code only; anything unexpected is unavailable', async () => {
  const refused = ports({ reply: { outcome: 'refused', reason: 'not_confirmable' } });
  const res = await handleAccountCompletionActivation(request(), binding, refused.p);
  assertEquals(res.status, 409); assertEquals(await res.json(), { outcome: 'refused', reason: 'not_confirmable' });
  for (const reply of [null, { outcome: 'activated', activationId: '30000000-0000-4000-8000-000000000004' }, { outcome: 'refused', reason: 'Bad Reason!' }]) {
    assertEquals((await handleAccountCompletionActivation(request(), binding, ports({ reply }).p)).status, 503);
  }
  const errored = ports({ confirm: async () => ({ data: null, error: { message: 'x' } }) });
  assertEquals((await handleAccountCompletionActivation(request(), binding, errored.p)).status, 503);
});
Deno.test('operator boundary: unauthenticated, wrong or malformed credentials refuse before payments, body, binding or RPC', async () => {
  for (const auth of [null, 'Bearer ', `Bearer ${OPERATOR}x`, `Bearer ${OPERATOR.slice(0, -1)}`, `bearer ${OPERATOR}`, OPERATOR, `Basic ${OPERATOR}`]) {
    let touched = 0; const { p, calls } = ports({ paymentsSetting: () => { touched++; return 'false'; }, currentBinding: async () => { touched++; return binding; } });
    const res = await handleAccountCompletionActivation(request(undefined, { auth }), binding, p);
    assertEquals(res.status, 401); assertEquals(await res.json(), { outcome: 'unauthorized' }); assertEquals([touched, calls.length], [0, 0]);
  }
  // A runtime without its credential refuses everything, even a matching-looking header.
  const none = ports({ operatorCredential: () => undefined });
  assertEquals((await handleAccountCompletionActivation(request(undefined, { auth: 'Bearer ' }), binding, none.p)).status, 401);
  assertEquals((await handleAccountCompletionActivation(request(), binding, none.p)).status, 401);
});
Deno.test('the credential alone is not authority: replayed, wrong or expired proposals are refused by SQL and passed through by code', async () => {
  for (const reason of ['not_confirmable', 'drain_authority_unavailable', 'checkout_unsettled', 'completion_not_disabled']) {
    const { p } = ports({ reply: { outcome: 'refused', reason } });
    const res = await handleAccountCompletionActivation(request(), binding, p);
    assertEquals(res.status, 409); const body = await res.json(); assertEquals(body, { outcome: 'refused', reason });
    assertEquals(JSON.stringify(body).includes(CHALLENGE), false);
  }
});
