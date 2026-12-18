/**
 * R9 #2173 — the Auto fallback facts the Edge coaching diagnostic reports (`get-ai-suggestions/index.ts`, the
 * `fallback_*` fields; steps from `providers/approvedSelections.ts` `AutoStep`). The client re-checks every value against
 * these closed lists before it reaches analytics, so a server bug can never forward free text. Parity with the Edge
 * source is pinned by `coachingFallbackCodes2173.test.ts`.
 *
 * Without these fields a received receipt could not tell a move to Claude from an ordinary answer, so automatic fallback
 * could only ever be proven by unit tests.
 */
export const FALLBACK_STEPS = ['selected_gemini', 'claude', 'other_gemini'] as const;
export type FallbackStep = typeof FALLBACK_STEPS[number];

/** What happened to Claude on this request: not needed, skipped (and why), or reserved and tried. */
export const FALLBACK_CLAUDE_OUTCOMES = ['not_needed', 'not_eligible', 'unavailable', 'no_time', 'cap_reached', 'cap_unavailable', 'reserved'] as const;
/**
 * The 10-minute Claude override, exactly the values the Edge assigns today: none, applied to this request, cleared, or its
 * clear skipped. PO 2026-12-18: the top Gemini always goes first, so a Claude answer no longer sets an override.
 */
export const FALLBACK_OVERRIDE_EDGE_OUTCOMES = ['none', 'applied', 'cleared', 'clear_skipped'] as const;
/**
 * The two codes the earlier Edge assigned (a Claude answer set the override, or did not). Still READ, so a newer client keeps
 * a valid record whole if the Edge is rolled back; the current Edge never sends them (coachingFallbackCodes2173.test.ts).
 */
export const FALLBACK_OVERRIDE_LEGACY_OUTCOMES = ['set', 'not_set'] as const;
/** What the client accepts: the current Edge's values plus exactly the two legacy codes. Anything else is rejected. */
export const FALLBACK_OVERRIDE_OUTCOMES = [...FALLBACK_OVERRIDE_EDGE_OUTCOMES, ...FALLBACK_OVERRIDE_LEGACY_OUTCOMES] as const;

/** Every path the Edge can report: one to three distinct steps, in order, joined by `>`. */
export const FALLBACK_PATHS: readonly string[] = Object.freeze((() => {
    const out: string[] = [];
    const walk = (path: FallbackStep[]) => {
        if (path.length > 0) out.push(path.join('>'));
        if (path.length === FALLBACK_STEPS.length) return;
        for (const step of FALLBACK_STEPS) if (!path.includes(step)) walk([...path, step]);
    };
    walk([]);
    return out;
})());

export interface CoachingFallbackFields {
    fallback_mode?: 'auto';
    fallback_path?: string;
    fallback_moved?: boolean;
    fallback_claude?: typeof FALLBACK_CLAUDE_OUTCOMES[number];
    fallback_override?: typeof FALLBACK_OVERRIDE_OUTCOMES[number];
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);

/**
 * The fallback fields as the Edge reported them, re-validated. All five or none: a request outside Auto (switch off, a
 * pin, Fixed, a cache replay, a refusal before any provider) reports none, and so does a diagnostic whose fallback facts
 * do not hang together (an unknown code, or `moved` that disagrees with the path), because half a fallback record could
 * be read as a move that never happened.
 */
export function coachingFallbackFields(server: Record<string, unknown> | null): CoachingFallbackFields {
    if (!server || server.fallback_mode !== 'auto') return {};
    const path = server.fallback_path;
    const moved = server.fallback_moved;
    const claude = server.fallback_claude;
    const override = server.fallback_override;
    if (!oneOf(FALLBACK_PATHS, path) || typeof moved !== 'boolean' || moved !== path.includes('>')
        || !oneOf(FALLBACK_CLAUDE_OUTCOMES, claude) || !oneOf(FALLBACK_OVERRIDE_OUTCOMES, override)) return {};
    return { fallback_mode: 'auto', fallback_path: path, fallback_moved: moved, fallback_claude: claude, fallback_override: override };
}
