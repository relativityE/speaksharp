/**
 * Diagnostic only (Sam, J8 read-back GO 2026-12-22): for each family the readback found MISSING for the selected journey, where
 * the same family did appear among the rows the readback ALREADY fetched (the bound identity, release, traffic class and window),
 * as one closed label. It never changes a verdict, a required family or a reason, and it carries no id, timestamp or property.
 *
 * - `other-journey-same-boot`: a row of the family carries this journey's boot but another journey (a journey-binding gap).
 * - `other-boot`: a row of the family exists only under another boot (a later or earlier page load).
 * - `not-seen`: no row of the family in what the readback fetched (in this traffic class: a row of another class is never read).
 *
 * Pre-journey families are boot-scoped, so for them only `other-boot` or `not-seen` can apply.
 */
export const MISSING_FAMILY_SCOPES = Object.freeze(['other-journey-same-boot', 'other-boot', 'not-seen'] as const);
export type MissingFamilyScope = typeof MISSING_FAMILY_SCOPES[number];

export interface ScopeRow { event: string; journeyId?: string | null; bootId?: string | null }

const id = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function missingFamilyScope(
    rows: readonly ScopeRow[],
    selected: { journeyId: string; bootId: string },
    missing: readonly string[],
    governed: readonly string[],
    preJourney: readonly string[],
): Record<string, MissingFamilyScope> {
    const out: Record<string, MissingFamilyScope> = {};
    const known = new Set(governed);
    for (const family of [...new Set(missing)].sort()) {
        // Only a governed family name is ever a key: anything else the evaluator reported is left out.
        if (!known.has(family)) continue;
        const of = rows.filter((r) => r?.event === family);
        const sameBootOtherJourney = !preJourney.includes(family)
            && of.some((r) => id(r.bootId) !== '' && id(r.bootId) === selected.bootId && id(r.journeyId) !== selected.journeyId);
        const otherBoot = of.some((r) => id(r.bootId) !== '' && id(r.bootId) !== selected.bootId);
        out[family] = sameBootOtherJourney ? 'other-journey-same-boot' : otherBoot ? 'other-boot' : 'not-seen';
    }
    return out;
}
