/**
 * What an account chose to improve, in priority order, kept in this browser across sign-out (PO 2026-12-27).
 *
 * Same rule as the Custom picks: the key holds a one-way digest of the account id and the value is exactly a list of known names. No
 * measurement or feedback text is ever stored.
 */
import { progressAccountDigest } from './progressFocusPreference';
import { safeLocalStorageGet, safeLocalStorageRemove, safeLocalStorageSet } from './safeStorage';

export const PROGRESS_GOALS = ['pauses', 'fillers', 'pace', 'ai_feedback'] as const;
export type ProgressGoal = (typeof PROGRESS_GOALS)[number];
export const GOAL_LABEL: Readonly<Record<ProgressGoal, string>> = {
    pauses: 'Pauses', fillers: 'Filler words', pace: 'Pace', ai_feedback: 'AI feedback',
};

const PREFIX = 'speaksharp_progress_goals_v1:';
const KEPT_KEY = /^speaksharp_progress_goals_v1:acct-[0-9a-f]{16}$/;

/** The exact record this file writes, or null: anything else is never read and never kept. */
function parseGoals(value: string | null): ProgressGoal[] | null {
    if (value === null) return null;
    let v: unknown;
    try { v = JSON.parse(value); } catch { return null; }
    if (!Array.isArray(v) || v.length < 1 || new Set(v).size !== v.length) return null;
    if (!v.every((id): id is ProgressGoal => (PROGRESS_GOALS as readonly unknown[]).includes(id))) return null;
    return JSON.stringify(v) === value ? v : null;
}

export const progressGoalsKey = (ownerId: string): string => `${PREFIX}${progressAccountDigest(ownerId)}`;

/** Highest priority first; empty when nothing was chosen. */
export const readProgressGoals = (ownerId: string): ProgressGoal[] => parseGoals(safeLocalStorageGet(progressGoalsKey(ownerId))) ?? [];

/** False when the browser refused to keep the choice. */
export function writeProgressGoals(ownerId: string, goals: readonly ProgressGoal[]): boolean {
    const key = progressGoalsKey(ownerId);
    if (goals.length > 0) return safeLocalStorageSet(key, JSON.stringify(goals));
    safeLocalStorageRemove(key);
    return safeLocalStorageGet(key) === null;
}

/** What sign-out may keep: exactly this key shape holding exactly a list of known goals. */
export const isKeptProgressGoalsRecord = (key: string, value: string | null): boolean => KEPT_KEY.test(key) && parseGoals(value) !== null;
