import type { ReadinessModel } from '../modelReadiness.ts';
import { type AdapterFamily, parseProviderDescriptor, PROVIDER_CATALOG, type ProviderDescriptor } from './catalog.ts';
import { createClaudeAdapter } from './claude.ts';
import { claudeModel } from './claudeModels.ts';
import { createGeminiAdapter } from './gemini.ts';
import { discoverGeminiReadinessModels, geminiAlternateModel, geminiReadinessModel } from './geminiModels.ts';
import type { CoachingProvider } from './types.ts';
import {
  type ApprovedSelection, APPROVED_ORDINARY_SELECTIONS, AUTO_SELECTION_ID, type AutoPlan, CONFIGURED_AUTO_PLAN, CONFIGURED_SELECTION_ID,
  configuredServingPair,
} from './approvedSelections.ts';

/**
 * The provider ids the database can persist today. The authority receipt table's CHECK and `persist_ai_suggestion_with_authority_v1`
 * accept `google_gemini` only; widening that is the tracked follow-on SQL/frontend scope, not this change.
 */
export const PERSISTABLE_PROVIDER_IDS: ReadonlySet<string> = new Set(['google_gemini', 'anthropic_claude']);

/**
 * THE reviewed selection. Gemini stays the default; choosing another provider is a reviewed code change and redeploy (as a different
 * Gemini model is a reviewed contract.json change), never a runtime drop-in. It deliberately does not live in contract.json, whose exact
 * key set and bytes are pinned by the model-currency proof and the native coaching evidence profiles.
 */
export const SELECTED_PROVIDER_ID: string | null = configuredServingPair(CONFIGURED_SELECTION_ID)?.provider ?? null;

/** The installed wire protocols. A descriptor of an installed family is data; a new family is reviewed code here. */
export const ADAPTERS: Readonly<Record<AdapterFamily, (descriptor: ProviderDescriptor) => CoachingProvider>> = Object.freeze({
  'gemini-generate-content': createGeminiAdapter,
  'anthropic-messages': createClaudeAdapter,
});

/**
 * Every catalogued descriptor built through its installed family, by id. Refuses (throws at module load, so the function cannot
 * deploy half-built) a duplicate id, a family with no installed adapter, or an adapter that reports a different id or key variable.
 */
export function buildProviders(
  catalog: readonly ProviderDescriptor[],
  adapters: Readonly<Record<string, (descriptor: ProviderDescriptor) => CoachingProvider>> = ADAPTERS,
): Readonly<Record<string, CoachingProvider>> {
  const built: Record<string, CoachingProvider> = {};
  for (const descriptor of catalog) {
    if (Object.hasOwn(built, descriptor.id)) throw new Error(`provider catalogue: duplicate id ${descriptor.id}`);
    if (!Object.hasOwn(adapters, descriptor.family)) throw new Error(`provider catalogue: no installed adapter for ${descriptor.id}`);
    const provider = adapters[descriptor.family](descriptor);
    if (provider.id !== descriptor.id || provider.keyVariable !== descriptor.keyVariable) {
      throw new Error(`provider catalogue: adapter does not match descriptor ${descriptor.id}`);
    }
    built[descriptor.id] = provider;
  }
  return Object.freeze(built);
}

/** Every adapter this build ships, by id. */
export const PROVIDERS: Readonly<Record<string, CoachingProvider>> = buildProviders(PROVIDER_CATALOG);

/**
 * The reviewed selection (SELECTED_PROVIDER_ID) resolved to an adapter, or null. Null — refused by the handler as a configuration
 * failure BEFORE admission, quota or any provider call — when the id is missing or not a string, names no shipped adapter, or names
 * one the database cannot persist. Nothing is selected at runtime from a request or an environment variable.
 */
export function selectProvider(
  configured: unknown,
  providers: Readonly<Record<string, CoachingProvider>> = PROVIDERS,
  persistable: ReadonlySet<string> = PERSISTABLE_PROVIDER_IDS,
): CoachingProvider | null {
  if (typeof configured !== 'string' || !Object.hasOwn(providers, configured) || !persistable.has(configured)) return null;
  const provider = providers[configured];
  return provider.id === configured ? provider : null;
}

// ── MODEL CATALOG AND SELECTION (adapter refactor, PO 2026-11-29) ─────────────────────────────────────────────────────────
// The shared coaching flow asks THIS module which models are candidates, how to discover them, and which adapter serves a
// model. It never imports a maker's module itself. Each installed maker contributes its own catalog functions; today only
// Gemini (moved unchanged from modelReadinessStore.ts), so every answer below is exactly the previous Gemini one.

interface MakerCatalog {
  readonly descriptor: ProviderDescriptor;
  /** The model as a coaching candidate (its accepted observed-version aliases), or null when this maker does not offer it. */
  readonly forId: (id: unknown) => ReadinessModel | null;
  /** The maker's bounded, ranked model discovery; null when it is unavailable or incomplete. */
  readonly discover: (apiKey: string, signal: AbortSignal) => Promise<ReadinessModel[] | null>;
  /** Auto's other-model hop (coaching fallback): a different model of this maker for a selected one, or null. */
  readonly alternate: (selected: string, ranking: readonly string[]) => string | null;
}
const GEMINI_DESCRIPTOR = PROVIDER_CATALOG.find((d) => d.id === 'google_gemini');
const MAKERS: readonly MakerCatalog[] = Object.freeze(GEMINI_DESCRIPTOR
  ? [{ descriptor: GEMINI_DESCRIPTOR, forId: geminiReadinessModel, discover: (key, signal) => discoverGeminiReadinessModels(key, signal),
    alternate: geminiAlternateModel }]
  : []);

/** The candidate a model id names (the readiness sweep and the selection-row check), or null. */
export function readinessModelFor(id: unknown): ReadinessModel | null {
  for (const maker of MAKERS) {
    const model = maker.forId(id);
    if (model) return model;
  }
  return null;
}

/** Ranked candidates from every installed maker whose key is configured (Gemini only today: exactly its previous discovery). */
export async function discoverReadinessModels(
  keyFor: (variable: string) => string | undefined, signal: AbortSignal,
): Promise<ReadinessModel[] | null> {
  const gemini = MAKERS[0];
  if (!gemini) return null;
  const apiKey = keyFor(gemini.descriptor.keyVariable);
  return apiKey ? await gemini.discover(apiKey, signal) : null;
}

/**
 * ONE SERVING SELECTION, LOCKED (PO 2026-11-29): the provider, the resolved model, its accepted observed versions, the key NAME
 * and the attempt function, frozen once. The handler resolves it once per coaching request. A pinned or Fixed request, and Auto
 * with the kill switch off, send every attempt (each retry included) through this same object: nothing re-selects mid-request.
 * The one exception is Auto with the kill switch on (coaching fallback, PO 2026-12-04): the request's ORDER is resolved once —
 * the selected Gemini, Claude (capped) and another Gemini, each its own locked selection, each tried at most once. Only a 429,
 * a 503 or the attempt's own timeout moves a Gemini's request to Claude; any other retryable failure moves only to the free other
 * Gemini (Sam on #2059). (The readiness sweep is deliberately not locked: it visits candidates.)
 */
export interface ServingSelection {
  readonly providerId: string;
  readonly model: string;
  readonly keyVariable: string;
  /** Accepted observed model versions for a selection-row model; undefined for the reviewed default (no alias check). */
  readonly observedVersions?: readonly string[];
  readonly attempt: CoachingProvider['attempt'];
  /** Present for a metered provider (Claude): every outbound attempt reserves spend first (see providers/types.ts). */
  readonly metered?: CoachingProvider['metered'];
}
function lock(provider: CoachingProvider, model: string, observedVersions?: readonly string[]): ServingSelection {
  return Object.freeze({ providerId: provider.id, model, keyVariable: provider.keyVariable,
    ...(observedVersions ? { observedVersions: Object.freeze([...observedVersions]) } : {}), attempt: provider.attempt,
    ...(provider.metered ? { metered: provider.metered } : {}) });
}

/** The adapter for a candidate model (selection-row serving and readiness probes), or null when no installed maker offers it. */
export function servingSelectionFor(id: string): ServingSelection | null {
  for (const maker of MAKERS) {
    const model = maker.forId(id);
    if (!model) continue;
    const provider = ADAPTERS[maker.descriptor.family](parseProviderDescriptor({ ...maker.descriptor, model: id }));
    return lock(provider, id, model.observedVersions);
  }
  return null;
}

/**
 * The reviewed default for ordinary traffic (readiness off, or the bootstrap model): the ONE configured selection
 * (coaching-selection.json), resolved through the qualification record and served by its existing adapter. Null — refused by
 * the handler as a configuration failure — for an unknown or unqualified id, a provider this build cannot persist, or a pair no
 * installed adapter serves. The incumbent pair serves exactly as before (catalogue model, no alias check); any other qualified
 * model must report itself (its accepted observed version is exactly the selected id).
 */
export function defaultServingSelection(
  selectionId: unknown = CONFIGURED_SELECTION_ID,
  approved: Readonly<Record<string, ApprovedSelection>> = APPROVED_ORDINARY_SELECTIONS,
  plan: AutoPlan | null = CONFIGURED_AUTO_PLAN,
): ServingSelection | null {
  // `auto` serves Auto's default Gemini (the incumbent) exactly as the incumbent line did; an invalid `auto` block fails closed.
  const pair = configuredServingPair(selectionId, plan, approved);
  if (!pair) return null;
  const provider = selectProvider(pair.provider);
  const descriptor = provider ? PROVIDER_CATALOG.find((d) => d.id === provider.id) : undefined;
  if (!provider || !descriptor) return null;
  if (pair.model === descriptor.model) return lock(provider, descriptor.model);
  const adapter = ADAPTERS[descriptor.family](parseProviderDescriptor({ ...descriptor, model: pair.model }));
  return adapter.id === provider.id ? lock(adapter, pair.model, [pair.model]) : null;
}

/**
 * True when the configured line is Auto (with a valid `auto` block). Readiness may keep choosing among Gemini models ONLY then —
 * exactly what the incumbent line allowed before. A line that names a pair (an adopted model, or the incumbent named on purpose)
 * is Fixed: readiness never probes around it and it never moves (turn-key, PO directive 2026-12-01; Sam on the fallback plan).
 */
export function configuredSelectionIsAuto(
  selectionId: unknown = CONFIGURED_SELECTION_ID,
  plan: AutoPlan | null = CONFIGURED_AUTO_PLAN,
): boolean {
  return selectionId === AUTO_SELECTION_ID && plan !== null;
}

/**
 * PO 2026-11-29 + Sam: THE PIN. An explicit (provider, model) choice beats every automatic selection. Only an APPROVED pair
 * resolves (today: Claude Sonnet 5.5 or Haiku 5.5); its accepted observed model is exactly the pinned id, so an answer that
 * reports any other model is refused. Null for anything else — and the handler then FAILS CLOSED: an explicit Claude choice that
 * cannot be used never silently becomes Gemini.
 */
export function pinnedServingSelection(pin: { provider: unknown; model: unknown }): ServingSelection | null {
  return pin.provider === 'anthropic_claude' ? claudeServingSelection(pin.model) : null;
}

/** An approved Claude model as a locked, metered selection whose answer must report exactly that model; else null. */
function claudeServingSelection(id: unknown): ServingSelection | null {
  if (!PERSISTABLE_PROVIDER_IDS.has('anthropic_claude')) return null;
  const model = claudeModel(id);
  const descriptor = PROVIDER_CATALOG.find((d) => d.id === 'anthropic_claude');
  if (!model || !descriptor) return null;
  const provider = ADAPTERS[descriptor.family](parseProviderDescriptor({ ...descriptor, model: model.id }));
  return provider.id === 'anthropic_claude' ? lock(provider, model.id, [model.id]) : null;
}

/**
 * Auto's paid hop (coaching fallback, PO 2026-12-04): the plan's qualified Claude model, metered like the pin (every attempt
 * reserves first, here against the monthly ordinary-traffic cap) and checked like the pin (the answer must name that model).
 */
export function fallbackServingSelection(plan: AutoPlan): ServingSelection | null {
  return plan.claude.provider === 'anthropic_claude' ? claudeServingSelection(plan.claude.model) : null;
}

/**
 * Auto's other-Gemini hop: a model different from the one this request selected (the incumbent when the selected model is not
 * it, else the next in readiness's stored ranking), locked with its own accepted version (a moved answer must name that model).
 */
export function alternateServingSelection(selectedModel: string, ranking: readonly string[] = []): ServingSelection | null {
  for (const maker of MAKERS) {
    if (!maker.forId(selectedModel)) continue;
    const alternate = maker.alternate(selectedModel, ranking);
    return alternate && alternate !== selectedModel ? servingSelectionFor(alternate) : null;
  }
  return null;
}
