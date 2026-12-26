/**
 * The Progress focus an account chose, kept in this browser across sign-out (PO 2026-12-23 A7 and 2026-12-24, finding #20).
 *
 * Sign-out removes everything else, so the record must not name the account: the key holds a one-way digest of the account id,
 * the value is exactly one of the three choices. The digest only keeps two accounts' choices apart in one browser; nothing is
 * authorised by it. The key prefix is unchanged, because the nightly reads it.
 */
import { contentDigest } from './contentDigest';
import { safeLocalStorageGet, safeLocalStorageRemove, safeLocalStorageSet } from './safeStorage';

export type ProgressFocusId = 'speak_clearly' | 'track_progress' | 'custom';

const PREFIX = 'speaksharp_analytics_tool_group_v1:';
const KEPT_KEY = /^speaksharp_analytics_tool_group_v1:acct-[0-9a-f]{16}$/;
const FOCUS_IDS: readonly string[] = ['speak_clearly', 'track_progress', 'custom'];

/** Older names of the three choices, still found under the old key. Sound Confident is retired (PO 2026-12-23). */
const LEGACY_FOCUS_IDS: Readonly<Record<string, ProgressFocusId>> = {
    delivery_control: 'speak_clearly',
    sound_confident: 'speak_clearly',
    message_clarity: 'speak_clearly',
    habit_progress: 'track_progress',
    session_proof: 'track_progress',
    transcript_quality: 'speak_clearly',
    custom_toolkit: 'custom',
};

function normalize(saved: string | null): ProgressFocusId | null {
    if (!saved) return null;
    if (FOCUS_IDS.includes(saved)) return saved as ProgressFocusId;
    return Object.prototype.hasOwnProperty.call(LEGACY_FOCUS_IDS, saved) ? LEGACY_FOCUS_IDS[saved] : null;
}

/** Two 32-bit digests (the id, and the id reversed), so two accounts in one browser do not share a key by chance. */
export function progressAccountDigest(ownerId: string): string {
    return `acct-${contentDigest(ownerId)}${contentDigest([...ownerId].reverse().join(''))}`;
}

export function progressFocusKey(ownerId: string): string {
    return `${PREFIX}${progressAccountDigest(ownerId)}`;
}

/** The account's saved focus, or null. A choice under the old key, which held the account id, is moved to the new one. */
export function readProgressFocus(ownerId: string): ProgressFocusId | null {
    const current = normalize(safeLocalStorageGet(progressFocusKey(ownerId)));
    const oldKey = `${PREFIX}${ownerId}`;
    const old = safeLocalStorageGet(oldKey);
    if (old === null) return current;
    const choice = current ?? normalize(old);
    // The old record goes only once the choice is stored under the new key: a refused write must not lose it.
    if (current || !choice || safeLocalStorageSet(progressFocusKey(ownerId), choice)) safeLocalStorageRemove(oldKey);
    return choice;
}

export function writeProgressFocus(ownerId: string, focus: ProgressFocusId): boolean {
    const saved = safeLocalStorageSet(progressFocusKey(ownerId), focus);
    if (saved) safeLocalStorageRemove(`${PREFIX}${ownerId}`);
    return saved;
}

/** What sign-out may keep: exactly this key shape holding exactly one of the three choices. */
export function isKeptProgressFocusRecord(key: string, value: string | null): boolean {
    return KEPT_KEY.test(key) && value !== null && FOCUS_IDS.includes(value);
}
