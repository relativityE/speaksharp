import contract from '../contract.json' with { type: 'json' };
import selectionConfig from '../coaching-selection.json' with { type: 'json' };

/**
 * QUALIFICATION RECORD for ordinary-traffic coaching (turn-key, PO directive 2026-12-01). A provider/model pair appears here
 * only after its separate qualification (adapter, provider version, evidence, privacy and cost limits) has landed; that may
 * need code or database changes. ADOPTION is then the one `selection` line in coaching-selection.json. Unknown or unqualified
 * ids resolve to null and the handler refuses before admission, quota or any provider call — never a silent substitute.
 *
 * The incumbent's model id is read from contract.json, whose bytes the model-currency proof pins, so this record cannot drift
 * from it. Claude stays out of this record: its approved models serve only authorized synthetic runs via the database pin.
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

/** The qualified pair an id names, or null (unknown, malformed or unqualified). */
export function resolveApprovedSelection(
  id: unknown,
  approved: Readonly<Record<string, ApprovedSelection>> = APPROVED_ORDINARY_SELECTIONS,
): ApprovedSelection | null {
  return typeof id === 'string' && Object.hasOwn(approved, id) ? approved[id] : null;
}
