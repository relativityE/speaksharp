import { readBoundedBody } from '../providerDecode.ts';
import { decodeClaudeAnswer, decodeClaudeError } from './claudeDecode.ts';
import { claudeCostNano, claudeModel, CLAUDE_MAX_TOKENS, claudeReservationNano } from './claudeModels.ts';
import { descriptorUrl, type ProviderDescriptor } from './catalog.ts';
import { TRANSCRIPT_PARTS, transcriptProperties } from '../transcriptPoints.ts';
import { type CoachingProvider, type MeteredUsage, type ProviderAttemptInput, type ProviderAttemptResult, SAFE_MODEL_ID } from './types.ts';

/**
 * PO 2026-11-29: the `anthropic-messages` adapter family — Claude through Anthropic's Messages API, raw fetch (Sam: matches the
 * Gemini adapter, sees the status, Retry-After and request id before any body is read, keeps the wire golden byte-pinned, adds no
 * dependency). Everything provider-specific stays here and in claudeDecode/claudeModels; the shared flow sees only the
 * normalized result.
 *
 *  - One user turn: the shared coaching prompt, unchanged.
 *  - Structured output: a JSON schema for the same two fields the shared classifier validates (its 240-character limits and
 *    non-blank rules stay enforced by the shared flow; Anthropic's schema subset has no string-length constraints).
 *  - `effort: low`; thinking stays the model's default (adaptive). No temperature (rejected by the 5.5 models) and no prefill.
 */
export const ANTHROPIC_VERSION = '2026-10-21';

export function claudeRequestBody(model: string, prompt: string, transcriptPoints = false): string {
  return JSON.stringify({
    model,
    max_tokens: CLAUDE_MAX_TOKENS,
    messages: [{ role: 'user', content: prompt }],
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            what_worked: { type: 'string' },
            what_to_try_next: { type: 'string' },
            ...(transcriptPoints ? transcriptProperties('string') : {}),
          },
          required: ['what_worked', 'what_to_try_next', ...(transcriptPoints ? TRANSCRIPT_PARTS : [])],
          additionalProperties: false,
        },
      },
    },
  });
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function createClaudeAdapter(descriptor: ProviderDescriptor): CoachingProvider {
  if (descriptor.family !== 'anthropic-messages') throw new Error('claude adapter: descriptor family mismatch');
  const model = claudeModel(descriptor.model);
  if (!model) throw new Error('claude adapter: model is not approved');
  const url = descriptorUrl(descriptor);
  return Object.freeze({
    id: descriptor.id,
    keyVariable: descriptor.keyVariable,
    metered: Object.freeze({
      bodyBytes: (prompt: string, transcriptPoints?: boolean) => new TextEncoder().encode(claudeRequestBody(model.id, prompt, transcriptPoints)).byteLength,
      reservationNano: (bodyBytes: number) => claudeReservationNano(model, bodyBytes),
      costNano: (usage: MeteredUsage) => claudeCostNano(model, { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
        cache_creation_input_tokens: usage.cacheWriteTokens, cache_read_input_tokens: usage.cacheReadTokens }),
    }),
    attempt: (input: ProviderAttemptInput) => claudeAttempt(url, model.id, input),
  });
}

async function claudeAttempt(url: string, model: string, { prompt, apiKey, signal, onResponse, transcriptPoints }: ProviderAttemptInput): Promise<ProviderAttemptResult> {
  // `fetch` is resolved at call time so the handler's tests (and only they) can replace it. The key travels in a header only.
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
    signal,
    body: claudeRequestBody(model, prompt, transcriptPoints),
  });
  // Sam: Anthropic's request id is kept with the attempt the moment headers arrive, even if the body later stalls or fails.
  const requestId = response.headers.get('request-id');
  onResponse(response.status, response.ok ? undefined : response.headers.get('retry-after'),
    requestId && REQUEST_ID.test(requestId) ? requestId : null);
  if (!response.ok) {
    const decoded = decodeClaudeError(response.status, await readBoundedBody(response));
    return { status: response.status, ok: false, errorCodes: decoded.codes, bodyUnreadable: false, answer: null,
      ...(decoded.stopRetrying ? { stopRetrying: true as const } : {}),
      // An error body reports no usage: the attempt stays UNSETTLED at its reservation (Sam: unknown usage is never assumed free).
      metering: { cause: decoded.cause, usage: null } };
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { status: response.status, ok: true, errorCodes: null, bodyUnreadable: true, answer: null, metering: { cause: 'unreadable', usage: null } };
  }
  const decoded = decodeClaudeAnswer(data);
  return {
    status: response.status, ok: true, errorCodes: null, bodyUnreadable: false,
    answer: {
      text: decoded.text ?? undefined,
      modelVersion: typeof decoded.model === 'string' && SAFE_MODEL_ID.test(decoded.model) ? decoded.model : null,
      codes: decoded.codes,
    },
    metering: { cause: decoded.cause, usage: decoded.usage ? { inputTokens: decoded.usage.input_tokens, outputTokens: decoded.usage.output_tokens,
      cacheWriteTokens: decoded.usage.cache_creation_input_tokens, cacheReadTokens: decoded.usage.cache_read_input_tokens } : null },
  };
}
