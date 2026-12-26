/**
 * The cards and trends an account picked for its Custom focus, kept in this browser across sign-out (PO 2026-12-26).
 *
 * Same rule as the focus choice (progressFocusPreference): sign-out removes everything else, so the record names no account.
 * The key holds a one-way digest of the account id; the value is exactly a list of known card names, nothing else.
 */
import { progressAccountDigest } from './progressFocusPreference';
import { safeLocalStorageGet, safeLocalStorageRemove, safeLocalStorageSet } from './safeStorage';

const STAT_IDS = ['total_sessions', 'speaking_pace', 'filler_words_per_min', 'total_practice_time', 'clarity_score', 'pause_rhythm',
    'avg_session_length', 'session_improvement'] as const;
const SLIDE_IDS = ['pace_trend', 'clarity_trend', 'pause_trend', 'weekly_activity', 'filler_words'] as const;
export type CustomStatCardId = (typeof STAT_IDS)[number];
export type CustomAnalysisSlideId = (typeof SLIDE_IDS)[number];
export interface CustomPicks { stats: string[]; slides: string[] }

export const DEFAULT_CUSTOM_PICKS: Readonly<CustomPicks> = Object.freeze({
    stats: ['speaking_pace', 'pause_rhythm', 'filler_words_per_min', 'clarity_score'] satisfies CustomStatCardId[],
    slides: ['pace_trend', 'pause_trend', 'clarity_trend', 'filler_words'] satisfies CustomAnalysisSlideId[],
});

const PREFIX = 'speaksharp_progress_custom_v1:';
const KEPT_KEY = /^speaksharp_progress_custom_v1:acct-[0-9a-f]{16}$/;
/** The two records every account of this browser shared before. Sign-out always removed them, so they are the signed-in account's. */
const OLD_STATS_KEY = 'speaksharp_custom_stat_cards_v1';
const OLD_SLIDES_KEY = 'speaksharp_custom_analysis_slides_v1';
const MAX_PICKS = 4;

const parsed = (value: string | null): unknown => {
    if (value === null) return null;
    try { return JSON.parse(value); } catch { return null; }
};
const isPickList = (v: unknown, known: readonly string[]): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= MAX_PICKS
    && v.every((id) => typeof id === 'string' && known.includes(id)) && new Set(v).size === v.length;

/** The exact record this file writes, or null: a record holding anything else is never read and never kept. */
function parsePicks(value: string | null): CustomPicks | null {
    const v = parsed(value) as Partial<CustomPicks> | null;
    if (!v || typeof v !== 'object' || !isPickList(v.stats, STAT_IDS) || !isPickList(v.slides, SLIDE_IDS)) return null;
    const picks = { stats: v.stats, slides: v.slides };
    return JSON.stringify(picks) === value ? picks : null;
}

/** An old record's known names (a retired card is dropped), or the usual ones when it holds none. */
const oldPicks = (value: string | null, known: readonly string[], usual: readonly string[]): string[] => {
    const v = parsed(value);
    const ids = Array.isArray(v) ? [...new Set(v.filter((id): id is string => typeof id === 'string' && known.includes(id)))].slice(0, MAX_PICKS) : [];
    return ids.length > 0 ? ids : [...usual];
};

export function customPicksKey(ownerId: string): string {
    return `${PREFIX}${progressAccountDigest(ownerId)}`;
}

/** The account's saved Custom picks, or null. Picks under the old shared records move to the signed-in account once. */
export function readCustomPicks(ownerId: string): CustomPicks | null {
    const current = parsePicks(safeLocalStorageGet(customPicksKey(ownerId)));
    const oldStats = safeLocalStorageGet(OLD_STATS_KEY);
    const oldSlides = safeLocalStorageGet(OLD_SLIDES_KEY);
    if (oldStats === null && oldSlides === null) return current;
    const picks = current ?? { stats: oldPicks(oldStats, STAT_IDS, DEFAULT_CUSTOM_PICKS.stats), slides: oldPicks(oldSlides, SLIDE_IDS, DEFAULT_CUSTOM_PICKS.slides) };
    // The old records go only once the picks are stored for the account: a refused write must not lose them.
    if (current || writeCustomPicks(ownerId, picks)) { safeLocalStorageRemove(OLD_STATS_KEY); safeLocalStorageRemove(OLD_SLIDES_KEY); }
    return picks;
}

export function writeCustomPicks(ownerId: string, { stats, slides }: CustomPicks): boolean {
    return safeLocalStorageSet(customPicksKey(ownerId), JSON.stringify({ stats, slides }));
}

/** What sign-out may keep: exactly this key shape holding exactly a list of known card names. */
export function isKeptCustomPicksRecord(key: string, value: string | null): boolean {
    return KEPT_KEY.test(key) && parsePicks(value) !== null;
}
