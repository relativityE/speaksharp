import contract from '../contract.json' with { type: 'json' };
import selectionConfig from '../coaching-selection.json' with { type: 'json' };

/**
 * QUALIFICATION RECORD for ordinary-traffic coaching (turn-key, PO directive 2026-12-01). A provider/model pair appears here
 * only after its separate qualification (adapter, provider version, evidence, privacy and cost limits) has landed; that may
 * need code or database changes. ADOPTION is then the one `selection` line in coaching-selection.json. Unknown or unqualified
 * ids resolve to null and the handler refuses before admission, quota or any provider call — never a silent substitute.
 *
 * The incumbent's model id is read from contract.json, whose bytes the model-currency proof pins, so this record cannot drift
 * from it. Claude is never a FIXED ordinary selection: its approved models serve authorized synthetic runs via the database pin,
 * and (coaching fallback, PO 2026-12-04) Auto mode's paid fallback hop, behind the kill switch and the monthly cap.
 *
 * THREE MODES (coaching fallback plan v2; a pin beats Fixed, Fixed beats Auto):
 *   - Pin: a `coaching_model_pin` row, read only for authorized synthetic runs. Never moves.
 *   - Fixed: `"selection": "<provider>:<model>"` naming one qualified pair (an adopted model, or the incumbent named on
 *     purpose). That model serves every request; it never moves, in a request or through readiness.
 *   - Auto: `"selection": "auto"` plus the `auto` block. Readiness picks the Gemini model (exactly the incumbent line's previous
 *     behaviour). With the kill switch (COACHING_FALLBACK_ENABLED) on, a request whose selected Gemini fails with a 429, a 503
 *     or its own attempt timeout moves within the same request: selected Gemini → Claude (capped, exactly 15 s) → another
 *     Gemini. Any other retryable failure (a 408, another 5xx, a transport error, an unreadable answer) never reaches Claude: it
 *     may move only to the free other Gemini (Sam on #2059).
 */
export interface ApprovedSelection {
  readonly provider: string;
  readonly model: string;
}

export const APPROVED_ORDINARY_SELECTIONS: Readonly<Record<string, ApprovedSelection>> = Object.freeze({
  [`google_gemini:${contract.model}`]: Object.freeze({ provider: 'google_gemini', model: contract.model }),
});

/** The one configured selection id (the line an adoption changes). */
export const CONFIGURED_SELECTION_ID: string = (selectionConfig as { selection: string }).selection;

/** The qualified pair an id names, or null (unknown, malformed or unqualified). `auto` is a mode, not a pair: null here. */
export function resolveApprovedSelection(
  id: unknown,
  approved: Readonly<Record<string, ApprovedSelection>> = APPROVED_ORDINARY_SELECTIONS,
): ApprovedSelection | null {
  return typeof id === 'string' && Object.hasOwn(approved, id) ? approved[id] : null;
}

// ── AUTO MODE (coaching fallback, PO 2026-12-04) ──────────────────────────────────────────────────────────────────────────
export const AUTO_SELECTION_ID = 'auto';

/** The Gemini pair Auto serves before readiness has chosen (the incumbent: exactly what the incumbent line served). */
export const AUTO_DEFAULT_GEMINI: ApprovedSelection = APPROVED_ORDINARY_SELECTIONS[`google_gemini:${contract.model}`];

/**
 * The Claude models qualified as Auto's paid fallback hop: the two already approved for the pin (same adapter, same pricing in
 * claudeModels.ts, same CHECK in the database). Privacy: the privacy page must name Anthropic before the kill switch goes on.
 * Cost: every Claude attempt reserves its worst case against the monthly cap first; a refused reservation skips Claude.
 */
export const APPROVED_FALLBACK_CLAUDE: Readonly<Record<string, ApprovedSelection>> = Object.freeze({
  'anthropic_claude:claude-sonnet-5-5': Object.freeze({ provider: 'anthropic_claude', model: 'claude-sonnet-5-5' }),
  'anthropic_claude:claude-haiku-5-5': Object.freeze({ provider: 'anthropic_claude', model: 'claude-haiku-5-5' }),
});

export type AutoStep = 'selected_gemini' | 'claude' | 'other_gemini';
/** PO 00:54Z: "Claude session is the order" (Claude second). Claude last stays a one-line alternative; nothing else is approved. */
export const APPROVED_AUTO_ORDERS: readonly (readonly AutoStep[])[] = Object.freeze([
  Object.freeze(['selected_gemini', 'claude', 'other_gemini'] as const),
  Object.freeze(['selected_gemini', 'other_gemini', 'claude'] as const),
]);
/** The cap is a revisable setting (PO: "$5/mth as a configuration value we can revisit"), bounded so a typo cannot open spend. */
export const AUTO_CAP_CEILING_USD = 100;
/** Sam (01:13Z): an override lasts at most 10 minutes. The database CHECK enforces the same ceiling. */
export const AUTO_OVERRIDE_MAX_MINUTES = 10;

export interface AutoPlan {
  readonly claude: ApprovedSelection;
  readonly order: readonly AutoStep[];
  /** The monthly Claude cap for ordinary traffic, nano-USD (1e-9 USD). Resets on the 1st (UTC). */
  readonly capNanoUsd: number;
  /** How long a successful move keeps requests on Claude (at most 10 minutes). */
  readonly overrideMs: number;
}

const AUTO_KEYS = ['claude', 'claudeMonthlyCapUsd', 'order', 'overrideMinutes'];

/**
 * The Auto plan the whole selection file names, or null. Null for anything but `selection: "auto"` with an `auto` block that has
 * exactly the reviewed keys, a qualified Claude pair, an approved order, a positive cap within the ceiling (whole nano-USD) and a
 * whole number of override minutes from 1 to 10. A null plan for an `auto` line is a configuration failure (fails closed).
 */
export function resolveAutoPlan(config: unknown): AutoPlan | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const { selection, auto } = config as { selection?: unknown; auto?: unknown };
  if (selection !== AUTO_SELECTION_ID || !auto || typeof auto !== 'object' || Array.isArray(auto)) return null;
  const block = auto as Record<string, unknown>;
  if (JSON.stringify(Object.keys(block).sort()) !== JSON.stringify(AUTO_KEYS)) return null;
  const claude = resolveApprovedSelection(block.claude, APPROVED_FALLBACK_CLAUDE);
  const order = Array.isArray(block.order)
    ? APPROVED_AUTO_ORDERS.find((approved) => approved.length === (block.order as unknown[]).length
      && approved.every((step, i) => (block.order as unknown[])[i] === step))
    : undefined;
  const cap = block.claudeMonthlyCapUsd;
  const capNanoUsd = typeof cap === 'number' && Number.isFinite(cap) ? Math.round(cap * 1e9) : NaN;
  const minutes = block.overrideMinutes;
  if (!claude || !order || !(typeof cap === 'number' && cap > 0 && cap <= AUTO_CAP_CEILING_USD)
    || !Number.isSafeInteger(capNanoUsd) || capNanoUsd < 1 || Math.abs(capNanoUsd - (cap as number) * 1e9) > 1e-3
    || !Number.isInteger(minutes) || (minutes as number) < 1 || (minutes as number) > AUTO_OVERRIDE_MAX_MINUTES) return null;
  return Object.freeze({ claude, order, capNanoUsd, overrideMs: (minutes as number) * 60_000 });
}

/** The configured Auto plan (null unless the line is `auto` with a valid block). */
export const CONFIGURED_AUTO_PLAN: AutoPlan | null = resolveAutoPlan(selectionConfig);

/**
 * The pair the configured line serves by default: Auto's default Gemini for `auto` (only with a valid plan), else the qualified
 * pair it names. Release-evidence readers and tests bind the default served model to this.
 */
export function configuredServingPair(
  id: unknown = CONFIGURED_SELECTION_ID,
  plan: AutoPlan | null = CONFIGURED_AUTO_PLAN,
  approved: Readonly<Record<string, ApprovedSelection>> = APPROVED_ORDINARY_SELECTIONS,
): ApprovedSelection | null {
  if (id === AUTO_SELECTION_ID) return plan ? AUTO_DEFAULT_GEMINI : null;
  return resolveApprovedSelection(id, approved);
}
