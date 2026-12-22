import type { CompletionBinding } from './accountClosureCompletionAdapter.ts';

// Deployed-worker confirmation of a proposed general activation (never-billed deletion). The reviewed release operation proposes
// an activation under fresh drain authority and holds a one-time challenge; this exact route lets the DEPLOYED account-closure
// worker confirm it with the scope it computes from its own runtime identity. Two authorities are both required: the operator
// credential boundary (the runtime's own service credential, compared in constant time before any body or SDK access) AND the
// separately owner-authorized, single-use proposal's challenge. Neither alone confirms. The caller cannot supply the scope;
// SQL re-checks every refusal before enabling anything. The challenge is never logged or echoed; only its hash is stored.
export const ACCOUNT_COMPLETION_ACTIVATION_PATH = '/account-closure/completion-activation';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[a-f0-9]{64}$/;
const MAX_BODY = 512;

/** Constant-time equality over UTF-8 bytes; length is not secret-dependent beyond the fixed credential format. */
export function sameCredential(presented: string, expected: string): boolean {
  const a = new TextEncoder().encode(presented), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0 && b.length > 0;
}

export type ActivationPorts = {
  /** The runtime's own operator credential; never read from the request. */
  operatorCredential(): string | undefined;
  currentBinding(): Promise<CompletionBinding>;
  paymentsSetting(): unknown;
  confirm(args: { p_activation_id: string; p_challenge: string; p_scope_digest: string }): Promise<{ data: unknown; error: unknown }>;
};

const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export async function handleAccountCompletionActivation(req: Request, binding: CompletionBinding, ports: ActivationPorts): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== 'POST' || url.search || url.hash) return reply(400, { outcome: 'invalid' });
  // Operator boundary first: nothing else (payments, body, binding, SDK) is touched for an unauthenticated caller.
  const header = req.headers.get('authorization') ?? '';
  const expected = ports.operatorCredential();
  if (!expected || !header.startsWith('Bearer ') || !sameCredential(header.slice(7), expected)) return reply(401, { outcome: 'unauthorized' });
  // Payments must be explicitly off in THIS runtime, before and after the confirmation.
  if (ports.paymentsSetting() !== 'false') return reply(503, { outcome: 'unavailable' });
  const length = Number(req.headers.get('content-length') ?? NaN);
  if (!Number.isInteger(length) || length < 1 || length > MAX_BODY) return reply(413, { outcome: 'invalid' });
  let body: unknown;
  try { const text = await req.text(); if (text.length > MAX_BODY) return reply(413, { outcome: 'invalid' }); body = JSON.parse(text); }
  catch { return reply(400, { outcome: 'invalid' }); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return reply(400, { outcome: 'invalid' });
  const keys = Object.keys(body).sort();
  const { activationId, challenge } = body as Record<string, unknown>;
  if (keys.join() !== 'activationId,challenge' || typeof activationId !== 'string' || !UUID.test(activationId)
    || typeof challenge !== 'string' || !HEX.test(challenge)) return reply(400, { outcome: 'invalid' });
  // The scope is the worker's own, re-derived now from its live runtime identity, and must not change across the call.
  const before = await ports.currentBinding();
  if (before.scopeDigest !== binding.scopeDigest) return reply(503, { outcome: 'unavailable' });
  const result = await ports.confirm({ p_activation_id: activationId, p_challenge: challenge, p_scope_digest: before.scopeDigest });
  const after = await ports.currentBinding();
  if (after.scopeDigest !== before.scopeDigest || ports.paymentsSetting() !== 'false') return reply(503, { outcome: 'unavailable' });
  if (result.error || result.data === null || typeof result.data !== 'object') return reply(503, { outcome: 'unavailable' });
  const data = result.data as Record<string, unknown>;
  if (data.outcome === 'activated' && data.activationId === activationId) return reply(200, { outcome: 'activated', scopeDigest: before.scopeDigest });
  if (data.outcome === 'refused' && typeof data.reason === 'string' && /^[a-z_]{1,40}$/.test(data.reason)) {
    return reply(409, { outcome: 'refused', reason: data.reason });
  }
  return reply(503, { outcome: 'unavailable' });
}
