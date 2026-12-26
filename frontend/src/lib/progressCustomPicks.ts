/**
 * The cards and trends an account picked for its Custom focus, kept in this browser across sign-out (PO 2026-12-26).
 *
 * Same rule as the focus choice (progressFocusPreference): sign-out removes everything else, so the record names no account.
 * The key holds a one-way digest of the account id; the value is exactly a list of known card names, nothing else.
 */
import { progressAccountDigest } from './progressFocusPreference';
import { safeLocalStorageGet, safeLocalStorageSet } from './safeStorage';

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

export function customPicksKey(ownerId: string): string {
    return `${PREFIX}${progressAccountDigest(ownerId)}`;
}

/**
 * The account's saved Custom picks, or null. Picks saved before 2026-12-26 are never read: that record was shared by every account of
 * the browser and names none, so it cannot be shown to be this one's. Sign-out removes it.
 */
export const readCustomPicks = (ownerId: string): CustomPicks | null => parsePicks(safeLocalStorageGet(customPicksKey(ownerId)));

export function writeCustomPicks(ownerId: string, { stats, slides }: CustomPicks): boolean {
    return safeLocalStorageSet(customPicksKey(ownerId), JSON.stringify({ stats, slides }));
}

/** What sign-out may keep: exactly this key shape holding exactly a list of known card names. */
export function isKeptCustomPicksRecord(key: string, value: string | null): boolean {
    return KEPT_KEY.test(key) && parsePicks(value) !== null;
}
