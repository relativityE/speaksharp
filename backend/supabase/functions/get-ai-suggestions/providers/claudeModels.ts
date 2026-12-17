/**
 * PO 2026-11-29: the APPROVED Claude models — exactly these two, by their documented IDs (no date suffix, no aliases). Prices are
 * Anthropic's list prices per token in nano-USD (1e-9 USD), used only to reserve a worst case before an attempt and to price the
 * usage Anthropic reports afterwards. Sonnet 5.5: $2 / $10 per million input / output tokens; Haiku 5.5: $0.10 / $0.50 for prompts
 * up to 100K tokens ($0.50 / $2.50 above). Cache reads are 0.1x input and 5-minute cache writes 1.25x input.
 * A different model or price is a reviewed change here (and in the pin table's CHECK), never runtime data.
 */
export interface ClaudeModel {
  readonly id: string;
  /** nano-USD per token, short prompts. */
  readonly inputNano: number;
  readonly outputNano: number;
  /** Long-prompt rates (Haiku above 100K input tokens); equal to the short rates when the model has one rate card. */
  readonly longInputNano: number;
  readonly longOutputNano: number;
  readonly longPromptTokens: number;
}

export const CLAUDE_MODELS: readonly ClaudeModel[] = Object.freeze([
  Object.freeze({ id: 'claude-sonnet-5-5', inputNano: 2_000, outputNano: 10_000, longInputNano: 2_000, longOutputNano: 10_000, longPromptTokens: Infinity }),
  Object.freeze({ id: 'claude-haiku-5-5', inputNano: 100, outputNano: 500, longInputNano: 500, longOutputNano: 2_500, longPromptTokens: 100_000 }),
]);

export function claudeModel(id: unknown): ClaudeModel | null {
  return CLAUDE_MODELS.find((m) => m.id === id) ?? null;
}

/** The request's output ceiling: thinking and the JSON answer both count against it, and it bounds the reservation. */
export const CLAUDE_MAX_TOKENS = 2_048;
/** Allowance for tokens the API adds around the prompt (message framing and the structured-output schema). */
export const CLAUDE_REQUEST_OVERHEAD_TOKENS = 1_000;

/**
 * The reservation for ONE billed attempt: every UTF-8 byte of the request body counted as a token (a token is never shorter than
 * one byte), plus the overhead allowance, at the input rate; plus the whole output ceiling at the output rate. The long-prompt
 * rate card applies whenever the bound could exceed its threshold, so the bound is never below the real charge.
 */
export function claudeReservationNano(model: ClaudeModel, requestBodyBytes: number): number {
  const inputBound = requestBodyBytes + CLAUDE_REQUEST_OVERHEAD_TOKENS;
  const long = inputBound > model.longPromptTokens;
  return inputBound * (long ? model.longInputNano : model.inputNano) + CLAUDE_MAX_TOKENS * (long ? model.longOutputNano : model.outputNano);
}

export interface ClaudeUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

/** The priced cost of reported usage (nano-USD, rounded up). */
export function claudeCostNano(model: ClaudeModel, usage: ClaudeUsage): number {
  const prompt = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
  const long = prompt > model.longPromptTokens;
  const input = long ? model.longInputNano : model.inputNano;
  const output = long ? model.longOutputNano : model.outputNano;
  return Math.ceil(usage.input_tokens * input + usage.cache_creation_input_tokens * input * 1.25
    + usage.cache_read_input_tokens * input * 0.1 + usage.output_tokens * output);
}
