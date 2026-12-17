import type { ProviderAnswerCodes, ProviderErrorCodes } from '../providerDecode.ts';
import type { ClaudeUsage } from './claudeModels.ts';

/**
 * CLAUDE'S wire decoding (PO + Sam 2026-11-29: translate inside the adapter; the browser keeps its existing codes and messages).
 * Anthropic's closed error `type` and `stop_reason` are mapped onto the shared canonical vocabularies (google.rpc codes — gRPC's
 * generic taxonomy) so the browser allowlist and `get_error_string` are unchanged. The server-side evidence keeps the exact
 * distinction (`cause`): spend cap, rate limit and overload stay distinguishable there. `error.message` and every other field are
 * never read.
 */
export type ClaudeCause =
  | 'answered' | 'refusal' | 'max_tokens' | 'no_answer' | 'spend_cap' | 'rate_limit' | 'overloaded' | 'server_error' | 'client_error'
  | 'unreadable';

const ERROR_TYPE_TO_STATUS: Readonly<Record<string, ProviderErrorCodes['error_status']>> = Object.freeze({
  invalid_request_error: 'INVALID_ARGUMENT',
  request_too_large: 'INVALID_ARGUMENT',
  authentication_error: 'UNAUTHENTICATED',
  permission_error: 'PERMISSION_DENIED',
  not_found_error: 'NOT_FOUND',
  rate_limit_error: 'RESOURCE_EXHAUSTED',
  api_error: 'INTERNAL',
  overloaded_error: 'UNAVAILABLE',
  billing_error: 'FAILED_PRECONDITION',
});
const STOP_TO_FINISH: Readonly<Record<string, ProviderAnswerCodes['finish_reason']>> = Object.freeze({
  end_turn: 'STOP',
  max_tokens: 'MAX_TOKENS',
  refusal: 'SAFETY',
});
const TOKEN_COUNT_MAX = 10_000_000;
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= TOKEN_COUNT_MAX ? value : null;

export interface ClaudeErrorDecode {
  codes: ProviderErrorCodes;
  cause: ClaudeCause;
  /** A spend-cap refusal: no retry can succeed, so the adapter tells the handler to stop now. */
  stopRetrying: boolean;
}

/** Classify a non-OK Anthropic body: only `error.type` and `error.details.error_code` are read. */
export function decodeClaudeError(status: number, bodyText: string | null): ClaudeErrorDecode {
  let parsed: unknown;
  try {
    parsed = bodyText === null ? null : JSON.parse(bodyText);
  } catch {
    parsed = null;
  }
  const error = (parsed as { error?: unknown } | null)?.error;
  const type = error && typeof error === 'object' ? (error as { type?: unknown }).type : undefined;
  const details = error && typeof error === 'object' ? (error as { details?: unknown }).details : undefined;
  const errorCode = details && typeof details === 'object' ? (details as { error_code?: unknown }).error_code : undefined;
  const spendCap = status === 429 && errorCode === 'enforced_spend_limit_reached';
  const error_status: ProviderErrorCodes['error_status'] = typeof type !== 'string' ? 'unparseable'
    : Object.hasOwn(ERROR_TYPE_TO_STATUS, type) ? ERROR_TYPE_TO_STATUS[type] : 'other';
  const cause: ClaudeCause = spendCap ? 'spend_cap'
    : type === 'rate_limit_error' || status === 429 ? 'rate_limit'
    : type === 'overloaded_error' || status === 529 ? 'overloaded'
    : status >= 500 ? 'server_error' : 'client_error';
  return { codes: { error_status, error_reason: null }, cause, stopRetrying: spendCap };
}

export interface ClaudeAnswerDecode {
  /** The joined `text` blocks, only for a complete answer (`stop_reason: end_turn`); null otherwise. */
  text: string | null;
  model: unknown;
  codes: ProviderAnswerCodes;
  cause: ClaudeCause;
  usage: ClaudeUsage | null;
}

/** Classify an OK Anthropic body. Thinking blocks are skipped; only a finished turn yields text. */
export function decodeClaudeAnswer(data: unknown): ClaudeAnswerDecode {
  const d = (data && typeof data === 'object' ? data : {}) as { content?: unknown; stop_reason?: unknown; model?: unknown; usage?: unknown };
  const stop = d.stop_reason;
  const finish_reason: ProviderAnswerCodes['finish_reason'] = stop === undefined || stop === null ? null
    : typeof stop === 'string' && Object.hasOwn(STOP_TO_FINISH, stop) ? STOP_TO_FINISH[stop] : 'OTHER';
  const u = (d.usage && typeof d.usage === 'object' ? d.usage : {}) as Record<string, unknown>;
  const input = count(u.input_tokens);
  const output = count(u.output_tokens);
  const usage: ClaudeUsage | null = input === null || output === null ? null : {
    input_tokens: input, output_tokens: output,
    cache_creation_input_tokens: count(u.cache_creation_input_tokens) ?? 0,
    cache_read_input_tokens: count(u.cache_read_input_tokens) ?? 0,
  };
  const blocks = Array.isArray(d.content) ? d.content : [];
  const texts = blocks.filter((b): b is { type: 'text'; text: string } =>
    !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text);
  const finished = stop === 'end_turn';
  const text = finished && texts.length > 0 ? texts.join('') : null;
  const cause: ClaudeCause = stop === 'refusal' ? 'refusal' : stop === 'max_tokens' ? 'max_tokens' : text !== null ? 'answered' : 'no_answer';
  return {
    text,
    model: d.model,
    codes: {
      finish_reason, block_reason: null,
      prompt_tokens: usage ? usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens : null,
      output_tokens: usage?.output_tokens ?? null,
      // Anthropic counts thinking inside output_tokens; it is not reported separately.
      thinking_tokens: null,
      total_tokens: usage ? usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens + usage.output_tokens : null,
    },
    cause,
    usage,
  };
}
