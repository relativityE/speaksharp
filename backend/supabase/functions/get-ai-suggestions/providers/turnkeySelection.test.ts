import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { APPROVED_ORDINARY_SELECTIONS, CONFIGURED_SELECTION_ID, configuredServingPair } from './approvedSelections.ts';
import { PROVIDER_CATALOG } from './catalog.ts';
import { defaultServingSelection, PROVIDERS } from './registry.ts';

/**
 * Turn-key coaching (PO directive 2026-12-01): the ONE `selection` line in coaching-selection.json decides which qualified
 * provider/model ordinary traffic uses. These tests derive their expectation from the qualification record for whatever the
 * line names, so the same command proves baseline, swap and revert. Offline: `fetch` is replaced; no provider is called.
 */
type Seen = { url: string; body: string };
async function routeOnce(): Promise<{ seen: Seen[]; providerId: string; model: string; observed?: readonly string[] }> {
  const selection = defaultServingSelection();
  assert(selection, `configured selection ${CONFIGURED_SELECTION_ID} did not resolve`);
  const seen: Seen[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), body: String(init?.body ?? '') });
    return new Response(JSON.stringify({ candidates: [], modelVersion: selection.model }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    await selection.attempt({ prompt: 'PROMPT', apiKey: 'offline-test-key', signal: new AbortController().signal, onResponse: () => {} });
  } finally {
    globalThis.fetch = original;
  }
  return { seen, providerId: selection.providerId, model: selection.model, observed: selection.observedVersions };
}

Deno.test('turn-key: one offline request goes to exactly the configured, qualified provider/model', async () => {
  // `auto` serves Auto's default Gemini (the incumbent); a named pair serves exactly that pair (coaching fallback plan v2).
  const expected = configuredServingPair(CONFIGURED_SELECTION_ID);
  assert(expected, 'the configured selection must be in the qualification record');
  const r = await routeOnce();
  console.log(JSON.stringify({ configured: CONFIGURED_SELECTION_ID, provider: r.providerId, model: r.model, url: r.seen[0]?.url, observedVersions: r.observed ?? null }));
  assertEquals([r.providerId, r.model], [expected.provider, expected.model]);
  assertEquals(r.seen.length, 1);
  assert(r.seen[0].url.includes(expected.model) || r.seen[0].body.includes(expected.model), 'the request names the selected model');
  // The adapter is the shipped one for that provider (no new integration in an adoption).
  assertEquals(PROVIDERS[expected.provider]?.id, expected.provider);
  // An adopted (non-incumbent) model must report itself; the incumbent keeps the pre-turn-key behaviour.
  if (expected.model === PROVIDER_CATALOG.find((d) => d.id === expected.provider)?.model) assertEquals(r.observed, undefined);
  else assertEquals(r.observed, [expected.model]);
});

Deno.test('turn-key NEGATIVE: unknown, unqualified and malformed selections refuse (no silent substitute)', () => {
  assertEquals(defaultServingSelection('google_gemini:no-such-model'), null);
  // Claude's adapter is shipped, but its models are qualified only for synthetic runs (database pin), not ordinary traffic.
  assertEquals(defaultServingSelection('anthropic_claude:claude-haiku-5-5'), null);
  assertEquals(defaultServingSelection(''), null);
  assertEquals(defaultServingSelection(42), null);
  // `auto` is a mode, not a pair: with no valid `auto` block it refuses too (an invalid Auto plan fails closed).
  assertEquals(defaultServingSelection('auto', APPROVED_ORDINARY_SELECTIONS, null), null);
  // A qualified pair whose provider no shipped adapter serves also refuses.
  assertEquals(defaultServingSelection('nope:m', { 'nope:m': { provider: 'nope', model: 'm' } }), null);
});

Deno.test('turn-key: the qualification record is the only place a new pair becomes selectable', () => {
  for (const [id, pair] of Object.entries(APPROVED_ORDINARY_SELECTIONS)) {
    assertEquals(id, `${pair.provider}:${pair.model}`);
    assert(defaultServingSelection(id), `${id} is qualified but does not resolve to a shipped adapter`);
  }
});
