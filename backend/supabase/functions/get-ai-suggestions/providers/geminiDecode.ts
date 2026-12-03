import {
  PROVIDER_BLOCK_REASONS, PROVIDER_ERROR_INFO_REASONS, PROVIDER_ERROR_STATUSES, PROVIDER_FINISH_REASONS,
  type ProviderAnswerCodes, type ProviderErrorCodes,
} from '../providerDecode.ts';

/**
 * #1258 — GEMINI'S wire decoding (moved unchanged from providerDecode.ts by the adapter refactor, PO 2026-11-29). Gemini states its
 * reason in `error.status` (the google.rpc canonical code), `error.details[].reason` (google.rpc.ErrorInfo),
 * `candidates[0].finishReason`, `promptFeedback.blockReason` and the numeric `usageMetadata`. Only those fields are read, each
 * kept only when it is a member of its shared closed vocabulary; `error.message` and every other field are never read.
 */
const ERROR_INFO_TYPE = 'type.googleapis.com/google.rpc.ErrorInfo';
const TOKEN_COUNT_MAX = 10_000_000;

const member = <T extends string>(list: readonly T[], value: unknown): T | 'other' | null => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? value as T : 'other';
};

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= TOKEN_COUNT_MAX ? value : null;

/** Classify a non-OK provider body. Only `error.status` and ErrorInfo `reason` are read. */
export function decodeProviderError(bodyText: string | null): ProviderErrorCodes {
  let parsed: unknown;
  try {
    parsed = bodyText === null ? null : JSON.parse(bodyText);
  } catch {
    return { error_status: 'unparseable', error_reason: null };
  }
  const error = (parsed as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object') return { error_status: 'unparseable', error_reason: null };
  const status = member(PROVIDER_ERROR_STATUSES, (error as { status?: unknown }).status);
  const details = (error as { details?: unknown }).details;
  let reason: ProviderErrorCodes['error_reason'] = null;
  if (Array.isArray(details)) {
    const info = details.find((d) => d && typeof d === 'object' && (d as { '@type'?: unknown })['@type'] === ERROR_INFO_TYPE);
    reason = member(PROVIDER_ERROR_INFO_REASONS, info ? (info as { reason?: unknown }).reason : undefined);
  }
  return { error_status: status ?? 'unparseable', error_reason: reason };
}

/** Classify an OK provider answer. Only the finish/block reasons and the token counts are read. */
export function decodeProviderAnswer(responseData: unknown): ProviderAnswerCodes {
  const data = (responseData && typeof responseData === 'object' ? responseData : {}) as {
    candidates?: Array<{ finishReason?: unknown }>;
    promptFeedback?: { blockReason?: unknown };
    usageMetadata?: Record<string, unknown>;
  };
  const usage = data.usageMetadata && typeof data.usageMetadata === 'object' ? data.usageMetadata : {};
  return {
    finish_reason: member(PROVIDER_FINISH_REASONS, Array.isArray(data.candidates) ? data.candidates[0]?.finishReason : undefined),
    block_reason: member(PROVIDER_BLOCK_REASONS, data.promptFeedback?.blockReason),
    prompt_tokens: count(usage.promptTokenCount),
    output_tokens: count(usage.candidatesTokenCount),
    thinking_tokens: count(usage.thoughtsTokenCount),
    total_tokens: count(usage.totalTokenCount),
  };
}
