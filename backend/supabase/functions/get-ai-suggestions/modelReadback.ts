import { timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import contract from './contract.json' with { type: 'json' };
import { COACHING_MODEL_SELECTION_FIELDS, coachingServingModel } from './modelReadinessStore.ts';
import { defaultServingSelection, pinnedServingSelection, servingSelectionFor } from './providers/registry.ts';
import { readCoachingPin } from './providerSpend.ts';

/** PR 2 (PO 2026-11-29): the provider that serves a model, from the same registry the handler serves through. */
function providerFor(model: string, bootstrap: boolean): string | null {
  return (bootstrap ? defaultServingSelection() : servingSelectionFor(model) ?? null)?.providerId ?? null;
}

export function authorizeModelReadback(req: Request, serviceRole: string | undefined, header = 'Authorization'): boolean {
  if (req.method !== 'POST' || req.headers.has('Origin') || !serviceRole) return false;
  const enc = new TextEncoder();
  const actual = enc.encode(req.headers.get(header) ?? '');
  const expected = enc.encode(header === 'Authorization' ? 'Bearer ' + serviceRole : serviceRole);
  return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
}
/** The catalog the readback resolves through; the default is the real registry (offline tests swap in a second provider). */
export interface ReadbackCatalog { providerFor: (model: string, bootstrap: boolean) => string | null; modelFor: (id: unknown) => unknown }
export async function activeCoachingModelReadback(client: () => SupabaseClient, enabled: boolean, signal: AbortSignal,
  catalog: ReadbackCatalog = { providerFor, modelFor: (id) => servingSelectionFor(String(id)) },
  // The ordinary default the handler serves (the selection line); the handler passes its own so tests can inject it.
  configured: () => string = configuredModel,
  // Coaching fallback (PO 2026-12-04): Auto's state — mode, Claude model, cap use and any override. Passed ONLY while the kill
  // switch is on, so with it off the readback (and the admin-check wire golden) is exactly as before.
  fallback?: () => Promise<Record<string, unknown>>) {
  // `provider`/`model` = what SERVES the next request (the live selection the handler reads). `observed` = the last response
  // bound to THIS selection revision (a verified check of this model), else null: a late or cached answer from a previous
  // selection never makes the new one look observed.
  const bootstrap = bootstrapState(catalog, configured());
  // Sam on #2018: the pin serves ONLY authorized synthetic runs, so it never changes what serves ordinary traffic (reported
  // above/below as before). It is reported separately: the pinned pair, null (no pin), or 'unavailable' (unreadable/unusable).
  const pin = await readCoachingPin(client() as never, signal);
  const pinned = pin.kind === 'pinned' ? pinnedServingSelection(pin) : null;
  const syntheticRunPin = pin.kind === 'none' ? null
    : pinned ? { provider: pinned.providerId, model: pinned.model } : 'unavailable' as const;
  const state = await liveReadback(client, enabled, signal, catalog, bootstrap);
  if (!state) return state;
  return fallback ? { ...state, syntheticRunPin, fallback: await fallback() } : { ...state, syntheticRunPin };
}

// The configured ordinary-traffic model (the one selection line), not the incumbent contract literal (turn-key, PO 2026-12-01).
const configuredModel = () => defaultServingSelection()?.model ?? contract.model;

function bootstrapState(catalog: ReadbackCatalog, model: string) {
  return { provider: catalog.providerFor(model, true), model, revision: null, readiness: 'not_checked',
    serving: 'configured', source: 'bootstrap', bootstrapModel: model, providerVersion: null, observed: null,
    lastCheckAt: null, nextUserCheckAt: null, providerCheckAfter: null, lastCheckOutcome: null };
}

async function liveReadback(client: () => SupabaseClient, enabled: boolean, signal: AbortSignal, catalog: ReadbackCatalog,
  bootstrap: ReturnType<typeof bootstrapState>) {
  if (!enabled) return bootstrap;
  const fields = `${COACHING_MODEL_SELECTION_FIELDS},last_check_at,user_next_check_at,provider_check_after,last_check_outcome` as const;
  const { data, error } = await client().from('coaching_model_selection').select(fields)
    .eq('single', true).abortSignal(AbortSignal.any([signal, AbortSignal.timeout(700)])).maybeSingle();
  if (error || signal.aborted) return null;
  if (!data) return bootstrap;
  const selection = coachingServingModel(data, catalog.modelFor);
  if (selection.kind === 'unavailable') return null;
  const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
  const checking = typeof data.probe_deadline === 'string' && Date.parse(data.probe_deadline) > Date.now();
  const servingModel = selection.kind === 'ready' ? selection.model : bootstrap.model;
  const provider = catalog.providerFor(servingModel, selection.kind !== 'ready');
  const observedModel = data.verified && selection.kind === 'ready' ? selection.model : null;
  return {
    provider,
    model: servingModel,
    revision: Number.isSafeInteger(data.revision) ? data.revision : null,
    serving: 'configured', source: 'selection', bootstrapModel: bootstrap.model,
    readiness: checking ? 'checking' : data.verified ? 'verified' : data.checked ? 'unavailable' : 'not_checked',
    providerVersion: observedModel,
    observed: observedModel && provider ? { provider, model: observedModel, basis: 'verified_check_of_this_selection' } : null,
    lastCheckAt: date(data.last_check_at), nextUserCheckAt: date(data.user_next_check_at),
    providerCheckAfter: date(data.provider_check_after), lastCheckOutcome: data.last_check_outcome ?? null,
  };
}
