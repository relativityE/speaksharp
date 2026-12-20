import { assertEquals, assertStrictEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { PROVIDER_CATALOG, type ProviderDescriptor } from './catalog.ts';
import { GEMINI_API_URL } from './gemini.ts';
import { ADAPTERS, buildProviders, defaultServingSelection, PERSISTABLE_PROVIDER_IDS, pinnedServingSelection, PROVIDERS, SELECTED_PROVIDER_ID, selectProvider } from './registry.ts';
import type { CoachingProvider } from './types.ts';

const offline: CoachingProvider = {
  id: 'offline_double',
  keyVariable: 'OFFLINE_DOUBLE_KEY',
  attempt: () => Promise.reject(new Error('never called by the registry')),
};

Deno.test('Gemini stays the reviewed default; Claude is installed and persistable but serves only through the pin', () => {
  assertEquals(SELECTED_PROVIDER_ID, 'google_gemini');
  assertStrictEquals(selectProvider(SELECTED_PROVIDER_ID), PROVIDERS.google_gemini);
  assertEquals(defaultServingSelection()?.providerId, 'google_gemini');
  assertEquals(defaultServingSelection()?.metered, undefined, 'the default (Gemini) is not metered');
  assertEquals([...PERSISTABLE_PROVIDER_IDS], ['google_gemini', 'anthropic_claude']);
  assertEquals(Object.keys(PROVIDERS), ['google_gemini', 'anthropic_claude']);
  assertEquals(Object.isFrozen(PROVIDERS), true);
  assertEquals(PROVIDERS.google_gemini.keyVariable, 'GEMINI_API_KEY');
  assertEquals(PROVIDERS.anthropic_claude.keyVariable, 'ANTHROPIC_API_KEY');
  assertEquals(Object.keys(ADAPTERS), ['gemini-generate-content', 'anthropic-messages']);
  assertEquals(PROVIDER_CATALOG.map((d) => d.id), Object.keys(PROVIDERS), 'every shipped adapter is built from a catalogued descriptor');
});

Deno.test('the catalogue builds through installed families and refuses a duplicate, an uninstalled family or a mismatched adapter', () => {
  const gemini = PROVIDER_CATALOG[0];
  const second: ProviderDescriptor = { ...gemini, id: 'google_gemini_alt', model: 'gemini-alt-model' };
  // A second descriptor of an INSTALLED family needs no new code: it is built, and only its data differs.
  const built = buildProviders([gemini, second]);
  assertEquals(Object.keys(built), ['google_gemini', 'google_gemini_alt']);
  assertEquals(built.google_gemini_alt.keyVariable, gemini.keyVariable);
  assertEquals(selectProvider('google_gemini_alt', built), null, 'built, but the database cannot persist it, so it is not selectable');
  assertThrows(() => buildProviders([gemini, gemini]), Error, 'duplicate id');
  assertThrows(() => buildProviders([gemini], {}), Error, 'no installed adapter');
  assertThrows(() => buildProviders([gemini], { 'gemini-generate-content': () => offline }), Error, 'does not match descriptor');
  assertEquals(GEMINI_API_URL, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent');
});

Deno.test('a missing, non-string, unknown or prototype-named selection resolves to nothing', () => {
  for (const configured of [undefined, null, '', 42, {}, ['google_gemini'], 'GOOGLE_GEMINI', 'openai', 'toString', '__proto__', 'constructor']) {
    assertEquals(selectProvider(configured), null, String(configured));
  }
});

Deno.test('a shipped adapter the database cannot persist is refused, and an adapter filed under another id is refused', () => {
  assertEquals(selectProvider('offline_double', { ...PROVIDERS, offline_double: offline }), null, 'shipped but not persistable');
  assertEquals(selectProvider('offline_double', { offline_double: offline }, new Set(['offline_double'])), offline);
  assertEquals(selectProvider('google_gemini', { google_gemini: offline }, new Set(['google_gemini'])), null, 'id mismatch');
});

Deno.test('model catalog and selection: one frozen serving selection per model; the default is the reviewed catalogue model', async () => {
  const { defaultServingSelection, discoverReadinessModels, readinessModelFor, servingSelectionFor } = await import('./registry.ts');
  const hydrogen = servingSelectionFor('gemini-4-hydrogen');
  assertEquals(hydrogen && { providerId: hydrogen.providerId, model: hydrogen.model, keyVariable: hydrogen.keyVariable, observedVersions: hydrogen.observedVersions },
    { providerId: 'google_gemini', model: 'gemini-4-hydrogen', keyVariable: 'GEMINI_API_KEY', observedVersions: ['gemini-4-hydrogen'] });
  assertEquals(Object.isFrozen(hydrogen) && Object.isFrozen(hydrogen!.observedVersions), true, 'a locked selection cannot be changed mid-request');
  assertEquals(servingSelectionFor('gemini-3.4-flash'), null, 'not a candidate: below 3.5');
  assertEquals(servingSelectionFor('claude-haiku-5-5'), null, 'no installed maker offers it (PR 1 adds no provider)');
  // The default is the ONE configured, qualified selection (turn-key, PO directive 2026-12-01): the incumbent serves with no alias
  // check; an adopted pair must report itself.
  const { CONFIGURED_SELECTION_ID, configuredServingPair } = await import('./approvedSelections.ts');
  const { PROVIDER_CATALOG } = await import('./catalog.ts');
  const pair = configuredServingPair(CONFIGURED_SELECTION_ID)!;
  const incumbent = pair.model === PROVIDER_CATALOG.find((d) => d.id === pair.provider)?.model;
  const fallback = defaultServingSelection();
  assertEquals(fallback && [fallback.providerId, fallback.model, fallback.observedVersions],
    [pair.provider, pair.model, incumbent ? undefined : [pair.model]]);
  assertEquals(readinessModelFor('gemini-3.5-flash-lite')?.id, 'gemini-3.5-flash-lite');
  assertEquals(readinessModelFor(42), null);
  // Discovery asks only for the maker's key NAME and does nothing without a key.
  const asked: string[] = [];
  assertEquals(await discoverReadinessModels((name) => { asked.push(name); return undefined; }, new AbortController().signal), null);
  assertEquals(asked, ['GEMINI_API_KEY']);
});

Deno.test('the pin resolves ONLY an approved Claude pair, locked to exactly that model; anything else resolves to nothing', () => {
  for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
    const selection = pinnedServingSelection({ provider: 'anthropic_claude', model });
    assertEquals([selection?.providerId, selection?.model, selection?.keyVariable, selection?.observedVersions], ['anthropic_claude', model, 'ANTHROPIC_API_KEY', [model]]);
    assertEquals(typeof selection?.metered?.reservationNano, 'function', 'a Claude selection is metered');
    assertEquals(Object.isFrozen(selection), true);
  }
  for (const pin of [{ provider: 'anthropic_claude', model: 'claude-opus-5-5' }, { provider: 'anthropic_claude', model: 'claude-sonnet-5-5-20260101' },
    { provider: 'google_gemini', model: 'gemini-3.6-flash' }, { provider: 'google_gemini', model: 'claude-sonnet-5-5' },
    { provider: 'openai', model: 'claude-sonnet-5-5' }, { provider: null, model: null }, { provider: 'anthropic_claude', model: 42 }]) {
    assertEquals(pinnedServingSelection(pin), null, JSON.stringify(pin));
  }
});
