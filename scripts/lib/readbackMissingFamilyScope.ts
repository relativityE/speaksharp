/**
 * Diagnostic only (Sam, J8 read-back GO 2026-12-22): for each family the readback found MISSING for the selected journey, where
 * the same family did appear among the rows the readback ALREADY fetched (the bound identity, release, traffic class and window),
 * as one closed label. It never changes a verdict, a required family or a reason, and it carries no id, timestamp or property.
 *
 * - `other-journey-same-boot`: a row of the family carries this journey's boot and ANOTHER, non-blank journey id (a journey-binding
 *   gap). A row with a blank or missing journey id is never evidence of another journey.
 * - `other-boot`: a row of the family carries another, non-blank boot id (a later or earlier page load).
 * - `unclassified` (Sam on 1bc7ef68): rows of the family were fetched but none of them is evidence of either place: a row on this
 *   journey's own binding that the evaluator did not count (rejected for another reason), or a row with a blank boot or journey.
 *   Such a row is never evidence that the family was not seen.
 * - `not-seen`: no row of the family at all in what the readback fetched (in this traffic class: a row of another class is never
 *   read).
 *
 * Pre-journey families are boot-scoped, so for them `other-journey-same-boot` never applies; a row on this boot is `unclassified`.
 */
export const MISSING_FAMILY_SCOPES = Object.freeze(['other-journey-same-boot', 'other-boot', 'unclassified', 'not-seen'] as const);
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
        const sameBootOtherJourney = !preJourney.includes(family) && of.some((r) => id(r.bootId) !== '' && id(r.bootId) === selected.bootId
            && id(r.journeyId) !== '' && id(r.journeyId) !== selected.journeyId);
        const otherBoot = of.some((r) => id(r.bootId) !== '' && id(r.bootId) !== selected.bootId);
        out[family] = sameBootOtherJourney ? 'other-journey-same-boot' : otherBoot ? 'other-boot' : of.length > 0 ? 'unclassified' : 'not-seen';
    }
    return out;
}
