import { strict as assert } from 'node:assert';
const assertEquals = (a: unknown, b: unknown) => assert.deepEqual(a, b);
import contract from './contract.json' with { type: 'json' };
import { activeCoachingModelReadback, type ReadbackCatalog } from './modelReadback.ts';
import selectionLine from './coaching-selection.json' with { type: 'json' };
/**
 * The configured model, parsed from the one selection line (independent of the registry the readback resolves through). `auto`
 * serves Auto's default Gemini, the incumbent contract model (coaching fallback plan v2); a named pair serves that pair's model.
 */
const CONFIGURED_MODEL = selectionLine.selection === 'auto' ? contract.model : String(selectionLine.selection).split(':')[1];

/**
 * PR 2 (PO 2026-11-29): Ops Health reads WHAT SERVES the next request — provider and model — from the same live selection
 * the handler uses, separately from the last response observed for THAT selection. Offline swap: a second provider double
 * serves, then Gemini again; the readback names whichever serves, and a previous selection's result never counts as observed.
 */
const future = new Date(Date.now() + 60_000).toISOString();
const client = (row: Record<string, unknown> | null, pin: { data: unknown; error: unknown } = { data: null, error: null }) => () => ({
  from: (table: string) => { const q = { select: () => q, eq: () => q, abortSignal: () => q,
    maybeSingle: async () => (table === 'coaching_model_pin' ? pin : { data: row, error: null }) }; return q; },
}) as never;
const row = (model: string, revision: number, verified: boolean) => ({ model, revision, checked: true, verified,
  verified_until: future, next_probe_at: future, probe_deadline: null, last_check_at: null, user_next_check_at: null,
  provider_check_after: null, last_check_outcome: verified ? 'promoted' : null });
const signal = new AbortController().signal;

Deno.test('readback: the real registry names Gemini for a Gemini selection and for the bootstrap', async () => {
  const hydrogen = await activeCoachingModelReadback(client(row('gemini-4-hydrogen', 3, true)), true, signal);
  assert.deepEqual([hydrogen?.provider, hydrogen?.model, hydrogen?.observed], ['google_gemini', 'gemini-4-hydrogen',
    { provider: 'google_gemini', model: 'gemini-4-hydrogen', basis: 'verified_check_of_this_selection' }]);
  const off = await activeCoachingModelReadback(client(null), false, signal);
  assert.deepEqual([off?.provider, off?.model, off?.observed], ['google_gemini', CONFIGURED_MODEL, null]);
});

Deno.test('readback swap: a second provider serves, then Gemini again — serving and observed follow the live selection only', async () => {
  const double: ReadbackCatalog = {
    providerFor: (model) => (model === 'second-model-1' ? 'claude_double' : model.startsWith('gemini-') ? 'google_gemini' : null),
    modelFor: (id) => (id === 'second-model-1' || id === 'gemini-4-hydrogen' || id === contract.model ? { id } : null),
  };
  // Gemini A served and was verified; the selection then switches to provider B (not yet verified). A late or cached A answer
  // does not touch the selection row, so the readback names B as serving and B's observed model stays unknown.
  const switched = await activeCoachingModelReadback(client(row('second-model-1', 4, false)), true, signal, double);
  assert.deepEqual([switched?.provider, switched?.model, switched?.observed, switched?.providerVersion], ['claude_double', 'second-model-1', null, null]);
  // B's own check binds a response to this revision: now observed.
  const bound = await activeCoachingModelReadback(client(row('second-model-1', 4, true)), true, signal, double);
  assert.deepEqual(bound?.observed, { provider: 'claude_double', model: 'second-model-1', basis: 'verified_check_of_this_selection' });
  // Back to Gemini.
  const back = await activeCoachingModelReadback(client(row('gemini-4-hydrogen', 5, true)), true, signal, double);
  assert.deepEqual([back?.provider, back?.model], ['google_gemini', 'gemini-4-hydrogen']);
  // Control: a model no installed provider offers is never reported as serving (the readback refuses instead of guessing).
  assert.equal(await activeCoachingModelReadback(client(row('unknown-model', 6, true)), true, signal, double), null);
});

Deno.test('readback with a pin (Sam on #2018): ordinary serving is unchanged; the run-scoped pin is reported separately', async () => {
  const pinned = await activeCoachingModelReadback(client(row('gemini-4-hydrogen', 3, true), { data: { provider: 'anthropic_claude', model: 'claude-haiku-5-5' }, error: null }), true, signal);
  assertEquals([pinned?.provider, pinned?.model, pinned?.source, pinned?.syntheticRunPin],
    ['google_gemini', 'gemini-4-hydrogen', 'selection', { provider: 'anthropic_claude', model: 'claude-haiku-5-5' }]);
  const off = await activeCoachingModelReadback(client(null, { data: { provider: 'anthropic_claude', model: 'claude-sonnet-5-5' }, error: null }), false, signal);
  assertEquals([off?.provider, off?.source, off?.syntheticRunPin], ['google_gemini', 'bootstrap', { provider: 'anthropic_claude', model: 'claude-sonnet-5-5' }]);
  // An unreadable or unapproved pin is named as such; it never changes or hides what serves ordinary traffic.
  const unreadable = await activeCoachingModelReadback(client(row('gemini-4-hydrogen', 3, true), { data: null, error: { code: '57014' } }), true, signal);
  assertEquals([unreadable?.provider, unreadable?.syntheticRunPin], ['google_gemini', 'unavailable']);
  const unapproved = await activeCoachingModelReadback(client(null, { data: { provider: 'anthropic_claude', model: 'claude-opus-5-5' }, error: null }), true, signal);
  assertEquals(unapproved?.syntheticRunPin, 'unavailable');
  // Control: no pin row → exactly the previous answer, with no synthetic pin.
  const none = await activeCoachingModelReadback(client(row('gemini-4-hydrogen', 3, true)), true, signal);
  assertEquals([none?.provider, none?.model, none?.source, none?.syntheticRunPin], ['google_gemini', 'gemini-4-hydrogen', 'selection', null]);
});
