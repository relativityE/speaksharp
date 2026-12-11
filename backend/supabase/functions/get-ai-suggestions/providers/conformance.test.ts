import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  PROVIDER_BLOCK_REASONS, PROVIDER_ERROR_INFO_REASONS, PROVIDER_ERROR_STATUSES, PROVIDER_FINISH_REASONS,
} from '../providerDecode.ts';
import { PROVIDER_CATALOG } from './catalog.ts';
import { ADAPTERS } from './registry.ts';
import { type CoachingProvider, type ProviderAttemptResult, SAFE_MODEL_ID } from './types.ts';

/**
 * ADAPTER CONFORMANCE (adapter refactor, PO 2026-11-29). Every installed adapter family must turn its maker's recorded wire
 * answers into the SAME normalized result the shared coaching flow relies on:
 *   - the status that arrived, `ok` exactly for 2xx, and `onResponse` called once, before any body read, with the Retry-After
 *     hint only on a non-2xx answer;
 *   - error and answer codes drawn ONLY from the shared closed vocabularies (or `other` / `unparseable` / null);
 *   - a model version that is a safe id or null; quota scope only on a readiness probe;
 *   - nothing from the body's free text and never the key in the result.
 * A new maker adds its own recorded fixtures below; the checks are the same for every maker.
 */
type Fixture = { name: string; probe?: boolean; response: () => Response; expect: Partial<ProviderAttemptResult> & { textIsString?: boolean } };

const KEY = 'conformance-fake-key';
const ECHO = 'SECRET echoed request words';
const geminiAnswer = (extra: Record<string, unknown> = {}) => Response.json({
  modelVersion: 'gemini-3.6-flash', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"version":"gemini_coaching_v1"}' }] } }], ...extra,
});
const geminiError = (status: number, code: string, details: unknown[] = [], headers: HeadersInit = {}) =>
  new Response(JSON.stringify({ error: { code: status, status: code, message: ECHO, details } }), { status, headers });

const claudeAnswer = (extra: Record<string, unknown> = {}) => Response.json({
  id: 'msg_01', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: '{"version":"gemini_coaching_v1"}' }],
  usage: { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, ...extra,
}, { headers: { 'request-id': 'req_011CTest' } });
const claudeError = (status: number, type: string, extra: Record<string, unknown> = {}, headers: HeadersInit = {}) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message: ECHO, ...extra } }), { status, headers: { 'request-id': 'req_011CErr', ...headers } });
const USAGE = { inputTokens: 1200, outputTokens: 300, cacheWriteTokens: 0, cacheReadTokens: 0 };

/** Recorded answers per adapter family. */
const FIXTURES: Record<string, Fixture[]> = {
  'gemini-generate-content': [
    { name: '200 answer', response: () => geminiAnswer({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 } }),
      expect: { status: 200, ok: true, errorCodes: null, bodyUnreadable: false, textIsString: true } },
    { name: '503 UNAVAILABLE with Retry-After', response: () => geminiError(503, 'UNAVAILABLE', [], { 'Retry-After': '7' }),
      expect: { status: 503, ok: false, errorCodes: { error_status: 'UNAVAILABLE', error_reason: null }, answer: null } },
    { name: '429 rate limit with ErrorInfo', response: () => geminiError(429, 'RESOURCE_EXHAUSTED',
      [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'RATE_LIMIT_EXCEEDED' }]),
      expect: { status: 429, ok: false, errorCodes: { error_status: 'RESOURCE_EXHAUSTED', error_reason: 'RATE_LIMIT_EXCEEDED' } } },
    { name: '429 per-model quota on a readiness probe', probe: true, response: () => geminiError(429, 'RESOURCE_EXHAUSTED', [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
        quotaDimensions: { model: 'gemini-3.6-flash' }, quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '31s' }]),
      expect: { status: 429, ok: false, readinessQuota: { scope: 'model', retryAfterMs: 31_000 } } },
    { name: 'unknown status and reason become other', response: () => geminiError(400, 'NOT_A_REAL_CODE',
      [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SECRET_TRANSCRIPT_WORDS' }]),
      expect: { status: 400, ok: false, errorCodes: { error_status: 'other', error_reason: 'other' } } },
    { name: 'non-JSON error body is unparseable', response: () => new Response(ECHO, { status: 500 }),
      expect: { status: 500, ok: false, errorCodes: { error_status: 'unparseable', error_reason: null } } },
    { name: 'malformed 200 body', response: () => new Response('{"candidates": [', { status: 200 }),
      expect: { status: 200, ok: true, bodyUnreadable: true, answer: null } },
    { name: 'safety block', response: () => Response.json({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [{ finishReason: 'SAFETY' }] }),
      expect: { status: 200, ok: true, bodyUnreadable: false } },
    { name: 'unsafe model version is dropped', response: () => geminiAnswer({ modelVersion: 'bad id with spaces/../' }),
      expect: { status: 200, ok: true } },
    { name: 'stalled error body stays bounded', response: () => new Response(new ReadableStream({ start() { /* never closes */ } }), { status: 502 }),
      expect: { status: 502, ok: false, errorCodes: { error_status: 'unparseable', error_reason: null } } },
  ],
  // PO 2026-11-29: Claude (Anthropic Messages). Errors and finishes translate onto the shared vocabularies inside the adapter;
  // the closed `metering.cause` keeps spend cap, rate limit and overload distinct for the server-side evidence.
  'anthropic-messages': [
    { name: '200 answer (thinking block skipped, text joined, usage kept)', response: () => claudeAnswer(),
      expect: { status: 200, ok: true, errorCodes: null, bodyUnreadable: false, textIsString: true, metering: { cause: 'answered', usage: USAGE } } },
    { name: '429 rate limit with Retry-After (retryable)', response: () => claudeError(429, 'rate_limit_error', {}, { 'retry-after': '7' }),
      expect: { status: 429, ok: false, errorCodes: { error_status: 'RESOURCE_EXHAUSTED', error_reason: null }, answer: null, metering: { cause: 'rate_limit', usage: null } } },
    { name: '429 spend cap stops retrying', response: () => claudeError(429, 'rate_limit_error', { details: { error_code: 'enforced_spend_limit_reached' } }),
      expect: { status: 429, ok: false, errorCodes: { error_status: 'RESOURCE_EXHAUSTED', error_reason: null }, stopRetrying: true, metering: { cause: 'spend_cap', usage: null } } },
    { name: '529 overloaded', response: () => claudeError(529, 'overloaded_error'),
      expect: { status: 529, ok: false, errorCodes: { error_status: 'UNAVAILABLE', error_reason: null }, metering: { cause: 'overloaded', usage: null } } },
    { name: '401 authentication', response: () => claudeError(401, 'authentication_error'),
      expect: { status: 401, ok: false, errorCodes: { error_status: 'UNAUTHENTICATED', error_reason: null }, metering: { cause: 'client_error', usage: null } } },
    { name: 'unknown error type becomes other', response: () => claudeError(400, 'SECRET_TRANSCRIPT_WORDS'),
      expect: { status: 400, ok: false, errorCodes: { error_status: 'other', error_reason: null } } },
    { name: 'non-JSON error body is unparseable', response: () => new Response(ECHO, { status: 500 }),
      expect: { status: 500, ok: false, errorCodes: { error_status: 'unparseable', error_reason: null }, metering: { cause: 'server_error', usage: null } } },
    { name: 'refusal is no answer', response: () => claudeAnswer({ stop_reason: 'refusal', content: [] }),
      expect: { status: 200, ok: true, bodyUnreadable: false, metering: { cause: 'refusal', usage: USAGE } } },
    { name: 'max_tokens is no answer', response: () => claudeAnswer({ stop_reason: 'max_tokens' }),
      expect: { status: 200, ok: true, metering: { cause: 'max_tokens', usage: USAGE } } },
    { name: 'malformed 200 body', response: () => new Response('{"content": [', { status: 200 }),
      expect: { status: 200, ok: true, bodyUnreadable: true, answer: null, metering: { cause: 'unreadable', usage: null } } },
    { name: 'unsafe model version is dropped', response: () => claudeAnswer({ model: 'bad id with spaces/../' }),
      expect: { status: 200, ok: true } },
    { name: 'stalled error body stays bounded', response: () => new Response(new ReadableStream({ start() { /* never closes */ } }), { status: 502 }),
      expect: { status: 502, ok: false, errorCodes: { error_status: 'unparseable', error_reason: null } } },
  ],
};

const inList = (list: readonly string[], value: unknown, extra: readonly unknown[]) => extra.includes(value) || list.includes(value as string);

/** Every normalized-result rule an adapter must keep; returns the violations (empty = conforming). */
export function conformanceViolations(result: ProviderAttemptResult, seen: Array<{ status: number; hint: string | null | undefined }>, probe: boolean): string[] {
  const v: string[] = [];
  if (seen.length !== 1) v.push(`onResponse called ${seen.length} times`);
  else {
    if (seen[0].status !== result.status) v.push('onResponse status differs from the result');
    if (result.ok && seen[0].hint !== undefined) v.push('a 2xx answer reported a wait hint');
  }
  if (result.ok !== (result.status >= 200 && result.status < 300)) v.push('ok does not match the status');
  if (result.ok && result.errorCodes !== null) v.push('a 2xx answer carries error codes');
  if (!result.ok && result.answer !== null) v.push('a failed answer carries an answer');
  if (result.errorCodes) {
    if (!inList(PROVIDER_ERROR_STATUSES, result.errorCodes.error_status, ['other', 'unparseable'])) v.push('error status outside the shared vocabulary');
    if (!inList(PROVIDER_ERROR_INFO_REASONS, result.errorCodes.error_reason, ['other', null])) v.push('error reason outside the shared vocabulary');
  }
  if (result.answer) {
    if (!inList(PROVIDER_FINISH_REASONS, result.answer.codes.finish_reason, ['other', null])) v.push('finish reason outside the shared vocabulary');
    if (!inList(PROVIDER_BLOCK_REASONS, result.answer.codes.block_reason, ['other', null])) v.push('block reason outside the shared vocabulary');
    if (result.answer.modelVersion !== null && !SAFE_MODEL_ID.test(result.answer.modelVersion)) v.push('unsafe model version');
  }
  if (result.readinessQuota && !probe) v.push('quota scope on a customer request');
  const text = JSON.stringify(result);
  if (text.includes(ECHO) || text.includes(KEY)) v.push('free text or the key leaked into the result');
  return v;
}

async function attempt(provider: CoachingProvider, fixture: Fixture) {
  const savedFetch = globalThis.fetch;
  const seen: Array<{ status: number; hint: string | null | undefined }> = [];
  globalThis.fetch = () => Promise.resolve(fixture.response());
  try {
    const result = await provider.attempt({ prompt: 'PROMPT', apiKey: KEY, signal: new AbortController().signal,
      ...(fixture.probe ? { readinessProbe: true as const } : {}), onResponse: (status, hint) => { seen.push({ status, hint }); } });
    return { result, seen };
  } finally {
    globalThis.fetch = savedFetch;
  }
}

for (const descriptor of PROVIDER_CATALOG) {
  const fixtures = FIXTURES[descriptor.family];
  Deno.test(`conformance: ${descriptor.id} (${descriptor.family}) has recorded fixtures`, () => {
    assertEquals(Array.isArray(fixtures) && fixtures.length > 0, true, 'every installed adapter family ships recorded fixtures');
  });
  for (const fixture of fixtures ?? []) {
    Deno.test(`conformance: ${descriptor.id} — ${fixture.name}`, async () => {
      const provider = ADAPTERS[descriptor.family](descriptor);
      const { result, seen } = await attempt(provider, fixture);
      assertEquals(conformanceViolations(result, seen, fixture.probe === true), []);
      const { textIsString, ...expected } = fixture.expect;
      for (const [key, value] of Object.entries(expected)) assertEquals((result as unknown as Record<string, unknown>)[key], value, key);
      if (textIsString) assertEquals(typeof result.answer?.text, 'string');
      if (fixture.name === 'unsafe model version is dropped') assertEquals(result.answer?.modelVersion, null);
      if (fixture.name === '503 UNAVAILABLE with Retry-After') assertEquals(seen[0].hint, '7');
      if (fixture.name === '429 rate limit with Retry-After (retryable)') assertEquals([seen[0].hint, result.stopRetrying], ['7', undefined]);
      if (fixture.name.startsWith('refusal') || fixture.name.startsWith('max_tokens')) assertEquals(result.answer?.text, undefined, 'no text without a finished turn');
    });
  }
}

Deno.test('conformance negative control: a deliberately broken adapter is caught', () => {
  const broken: ProviderAttemptResult = {
    status: 503, ok: true, bodyUnreadable: false, readinessQuota: { scope: 'model' },
    errorCodes: { error_status: ECHO as never, error_reason: 'MADE_UP' as never },
    answer: { text: ECHO, modelVersion: 'bad id', codes: { finish_reason: 'DONE' as never, block_reason: null, prompt_tokens: null,
      output_tokens: null, thinking_tokens: null, total_tokens: null } },
  };
  assertEquals(conformanceViolations(broken, [{ status: 200, hint: '5' }, { status: 503, hint: null }], false), [
    'onResponse called 2 times', 'ok does not match the status', 'a 2xx answer carries error codes', 'error status outside the shared vocabulary',
    'error reason outside the shared vocabulary', 'finish reason outside the shared vocabulary', 'unsafe model version',
    'quota scope on a customer request', 'free text or the key leaked into the result',
  ]);
});
