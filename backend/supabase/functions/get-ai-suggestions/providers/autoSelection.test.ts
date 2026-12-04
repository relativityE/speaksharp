import { assertEquals, assertStrictEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import contract from '../contract.json' with { type: 'json' };
import selectionConfig from '../coaching-selection.json' with { type: 'json' };
// Namespace import: on a tree without Auto mode the module still loads, so each check below fails as an assertion, not a crash.
import * as selections from './approvedSelections.ts';

// Coaching fallback (PO 2026-12-04, plan v2): `"selection": "auto"` plus one reviewed `auto` block. Every value is checked here,
// because a bad value must fail closed (no plan, so the handler refuses before quota or any provider call), never open spend.
const api = selections as unknown as {
  resolveAutoPlan?: (config: unknown) => null | { claude: { provider: string; model: string }; order: readonly string[]; capNanoUsd: number; overrideMs: number };
  configuredServingPair?: (id?: unknown, plan?: unknown, approved?: unknown) => null | { provider: string; model: string };
  CONFIGURED_AUTO_PLAN?: unknown;
};
const resolveAutoPlan = (config: unknown) => {
  assertEquals(typeof api.resolveAutoPlan, 'function', 'approvedSelections.ts exports resolveAutoPlan');
  return api.resolveAutoPlan!(config);
};
const servingPair = (...args: unknown[]) => {
  assertEquals(typeof api.configuredServingPair, 'function', 'approvedSelections.ts exports configuredServingPair');
  return (api.configuredServingPair as (...a: unknown[]) => unknown)(...args);
};

const SONNET = { provider: 'anthropic_claude', model: 'claude-sonnet-5-5' };
const HAIKU = { provider: 'anthropic_claude', model: 'claude-haiku-5-5' };
const INCUMBENT = { provider: 'google_gemini', model: contract.model };
const block = (over: Record<string, unknown> = {}) => ({
  selection: 'auto',
  auto: { claude: 'anthropic_claude:claude-sonnet-5-5', order: ['selected_gemini', 'claude', 'other_gemini'], claudeMonthlyCapUsd: 5, overrideMinutes: 10, ...over },
});

Deno.test('Auto: the reviewed selection file is Auto with Sonnet 5.5, Claude second, a $5 monthly cap and a 10-minute override; it serves the incumbent Gemini first', () => {
  assertEquals(selectionConfig.selection, 'auto');
  assertEquals(api.CONFIGURED_AUTO_PLAN, { claude: SONNET, order: ['selected_gemini', 'claude', 'other_gemini'], capNanoUsd: 5_000_000_000, overrideMs: 600_000 });
  assertEquals(resolveAutoPlan(selectionConfig), api.CONFIGURED_AUTO_PLAN);
  assertEquals(servingPair(), INCUMBENT);
});

Deno.test('Auto: each approved variant resolves exactly (Haiku, Claude last, a revised cap, 1 to 10 minutes)', () => {
  assertEquals(resolveAutoPlan(block({ claude: 'anthropic_claude:claude-haiku-5-5' }))?.claude, HAIKU);
  assertEquals(resolveAutoPlan(block({ order: ['selected_gemini', 'other_gemini', 'claude'] }))?.order, ['selected_gemini', 'other_gemini', 'claude']);
  assertEquals(resolveAutoPlan(block({ claudeMonthlyCapUsd: 0.5 }))?.capNanoUsd, 500_000_000);
  assertEquals(resolveAutoPlan(block({ claudeMonthlyCapUsd: 4.35 }))?.capNanoUsd, 4_350_000_000);
  assertEquals(resolveAutoPlan(block({ claudeMonthlyCapUsd: 100 }))?.capNanoUsd, 100_000_000_000);
  assertEquals(resolveAutoPlan(block({ overrideMinutes: 1 }))?.overrideMs, 60_000);
  assertEquals(resolveAutoPlan(block({ overrideMinutes: 10 }))?.overrideMs, 600_000);
  const plan = resolveAutoPlan(block());
  assertEquals(Object.isFrozen(plan), true, 'the plan cannot be changed after it is read');
});

Deno.test('Auto: anything outside the reviewed shape fails closed (no plan), so no request can reach Claude on a bad value', () => {
  const refused: Array<[string, unknown]> = [
    ['not an object', 'auto'], ['null', null], ['an array', [block()]],
    ['a Fixed line', { ...block(), selection: `google_gemini:${contract.model}` }],
    ['no auto block', { selection: 'auto' }], ['an array block', { selection: 'auto', auto: [] }],
    ['an extra key', block({ extra: true })], ['a missing key', { selection: 'auto', auto: { claude: 'anthropic_claude:claude-sonnet-5-5', order: ['selected_gemini', 'claude', 'other_gemini'], claudeMonthlyCapUsd: 5 } }],
    ['an unqualified Claude model', block({ claude: 'anthropic_claude:claude-opus-5-5' })],
    ['a Gemini pair in the Claude slot', block({ claude: `google_gemini:${contract.model}` })],
    ['a bare model name', block({ claude: 'claude-sonnet-5-5' })],
    ['Claude first', block({ order: ['claude', 'selected_gemini', 'other_gemini'] })],
    ['a repeated step', block({ order: ['selected_gemini', 'claude', 'claude'] })],
    ['a short order', block({ order: ['selected_gemini', 'claude'] })],
    ['an unknown step', block({ order: ['selected_gemini', 'claude', 'openai'] })],
    ['an order string', block({ order: 'selected_gemini,claude,other_gemini' })],
    ['a zero cap', block({ claudeMonthlyCapUsd: 0 })], ['a negative cap', block({ claudeMonthlyCapUsd: -5 })],
    ['a cap under one nano-dollar', block({ claudeMonthlyCapUsd: 1e-10 })],
    ['a fractional nano-dollar cap', block({ claudeMonthlyCapUsd: 5.0000000004 })],
    ['a cap above the $100 ceiling', block({ claudeMonthlyCapUsd: 100.01 })], ['a cap of $1000', block({ claudeMonthlyCapUsd: 1000 })],
    ['a NaN cap', block({ claudeMonthlyCapUsd: NaN })], ['an infinite cap', block({ claudeMonthlyCapUsd: Infinity })],
    ['a string cap', block({ claudeMonthlyCapUsd: '5' })],
    ['zero minutes', block({ overrideMinutes: 0 })], ['11 minutes', block({ overrideMinutes: 11 })],
    ['fractional minutes', block({ overrideMinutes: 2.5 })], ['string minutes', block({ overrideMinutes: '10' })],
  ];
  for (const [why, config] of refused) assertStrictEquals(resolveAutoPlan(config), null, why);
  // Control: the same builder with nothing changed resolves, so each refusal above is about its one change.
  assertEquals(resolveAutoPlan(block())?.claude, SONNET);
});

Deno.test('Auto: the default served pair is the incumbent Gemini only with a valid plan; Claude is never a Fixed selection', () => {
  const plan = resolveAutoPlan(block());
  assertEquals(servingPair('auto', plan), INCUMBENT);
  assertStrictEquals(servingPair('auto', null), null, 'an auto line with a bad block serves nothing (fails closed)');
  assertEquals(servingPair(`google_gemini:${contract.model}`, null), INCUMBENT, 'Fixed names its own pair');
  assertStrictEquals(servingPair('anthropic_claude:claude-sonnet-5-5', plan), null, 'Claude cannot be the Fixed line');
  assertStrictEquals(servingPair('google_gemini:gemini-unknown', plan), null);
  assertStrictEquals(servingPair(undefined, plan) !== null, true, 'the configured line resolves');
});
