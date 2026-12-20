import { test as base } from '@playwright/test';

/**
 * Run 47418828925 (portal_expiry): a stuck portal click waited out the 10-minute test timeout. The Stripe teardown sat in the
 * test body's `finally`, so it only started once the page closed, raced the worker shutting down and never finished: the
 * run's test clock stayed in the shared test account and refused every later billing run (run 47442342372).
 *
 * The teardown now also runs from a fixture. Playwright tears a fixture down after the test function ends or times out, so the
 * teardown starts even while the journey is still stuck, and the fixture's `timeout` gives it a slot of its own: it is not
 * squeezed by the test's spent time, and a hung Stripe call cannot hold the job past this budget. The test stays red; only
 * the run's own fixtures are removed (teardownBudget.test.ts forces the timeout on the real runner).
 */
export const STRIPE_TEARDOWN_MS = 180_000;

/** The teardown_timeout proof journey's own test timeout: long enough to make its fixture, short enough to stall past. */
export const TEARDOWN_PROOF_TIMEOUT_MS = 90_000;

export type StripeTeardown = {
  /** Registers this run's own teardown. Called at most once per test; a second owner is refused. */
  own(teardown: () => Promise<void>): void;
};

/** The same promise for every caller: the test body's `finally` and the fixture share one teardown and never delete twice. */
export function onceOnly(teardown: () => Promise<void>): () => Promise<void> {
  let started: Promise<void> | undefined;
  return () => (started ??= teardown());
}

type TeardownFixture = (deps: { playwright: unknown }, use: (owner: StripeTeardown) => Promise<void>) => Promise<void>;

/**
 * The `stripeTeardown` fixture: hands the test an owner, then awaits the registered teardown within `budgetMs`, its own slot.
 * `budgetMs` undefined shares the test's after-hooks slot.
 */
export function stripeTeardownFixture(budgetMs: number | undefined): [TeardownFixture, { timeout?: number }] {
  const fixture: TeardownFixture = async ({ playwright }, use) => {
    void playwright;
    let pending: (() => Promise<void>) | null = null;
    await use({ own: (teardown) => {
      if (pending) throw new Error('BILLING_JOURNEY:stripe_teardown_owned_twice');
      pending = teardown;
    } });
    const owned = pending as (() => Promise<void>) | null;
    if (owned) await owned();
  };
  return [fixture, budgetMs === undefined ? {} : { timeout: budgetMs }];
}

/** The given Playwright `test` with the `stripeTeardown` fixture added. */
export function withStripeTeardown(test: typeof base = base, budgetMs: number | undefined = STRIPE_TEARDOWN_MS) {
  return test.extend<{ stripeTeardown: StripeTeardown }>({ stripeTeardown: stripeTeardownFixture(budgetMs) });
}
