/**
 * Which check before the AI budget was slow, and for how long, as the Edge coaching diagnostic reports it
 * (`get-ai-suggestions/index.ts`, `COACHING_CHECKS`; pinned by `coachingSlowCheck.test.ts`). Sent only for a check that took 1 s
 * or more. Re-checked here against this closed list, so a server bug can never forward free text.
 */
export const COACHING_CHECKS = ['profile', 'user', 'app_instance', 'session', 'focus', 'consent', 'entitlement'] as const;
export const SLOW_CHECK_MS_MAX = 600_000;

export interface CoachingSlowCheckFields { slow_check?: typeof COACHING_CHECKS[number]; slow_check_ms?: number }

/** Both fields or neither: a name without a time, or a time without a name, says nothing. */
export function coachingSlowCheckFields(server: Record<string, unknown> | null): CoachingSlowCheckFields {
    const check = COACHING_CHECKS.find((name) => name === server?.slow_check);
    const ms = server?.slow_check_ms;
    if (!check || !Number.isInteger(ms) || Number(ms) < 0 || Number(ms) > SLOW_CHECK_MS_MAX) return {};
    return { slow_check: check, slow_check_ms: Number(ms) };
}
