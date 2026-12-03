/**
 * Gate for the Focus Points meaning-based (NLI) matcher. On in production; when on, the matcher is ON BY DEFAULT
 * for Focus Points with no separate opt-in (PO 2026-11-29; see `FocusMeaningOptIn.tsx`).
 *
 * Only the exact string `'true'` enables it. With the flag OFF nothing about Focus Points changes:
 * no worker is created, no model is fetched, no meaning UI is shown, and the keyword matcher's
 * outputs are what they were before this flag existed.
 *
 * Read at call time (not a module-load constant) so the gate is deterministically testable with
 * `vi.stubEnv` and no module resets — same pattern as `internalRoutes.ts`.
 */
export const isFocusMeaningMatcherEnabled = (): boolean =>
    import.meta.env.VITE_FOCUS_MEANING_MATCHER_ENABLED === 'true';
