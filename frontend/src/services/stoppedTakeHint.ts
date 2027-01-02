import { getRecoverableDraftForUser } from './sessionRecoveryDraft';

/**
 * U20: this tab's own page was refreshed or closed while it was recording THIS take. Display only: it carries no content,
 * frees nothing and recovers nothing. It lives in the tab, so it survives refreshing again while the next page waits, and
 * it counts only while the same account's interrupted draft is still that exact take. A draft alone never proves a take
 * stopped: the recording page rewrites it every 2 s, so a second tab can see one for a take that is still running.
 */
const KEY = 'speaksharp:stopped-take';

export function noteStoppedTake(take: { owner: string; sessionId: string }): void {
    try { sessionStorage.setItem(KEY, JSON.stringify({ owner: take.owner, sessionId: take.sessionId })); } catch { /* storage unavailable: no hint */ }
}

export function forgetStoppedTake(): void {
    try { sessionStorage.removeItem(KEY); } catch { /* nothing was stored either */ }
}

/** True while this tab's stopped take is still this account's interrupted draft. Anything else forgets the hint for good. */
export function ownTakeStopped(owner: string): boolean {
    try {
        const raw = sessionStorage.getItem(KEY);
        if (!raw) return false;
        const hint = JSON.parse(raw);
        const draft = getRecoverableDraftForUser(owner);
        if (hint?.owner === owner && draft?.recoveryState === 'active_interrupted' && draft.sessionId === hint.sessionId) return true;
    } catch { /* unreadable: forget it */ }
    forgetStoppedTake();
    return false;
}
