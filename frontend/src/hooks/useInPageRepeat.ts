import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLinkedRepeat } from './useLinkedRepeat';
import { getOpenAttemptForUser, openAttemptSnapshot, subscribeOpenAttempt } from '@/services/progress/openAttempt';
import { clearPracticeAgainIntent, getPracticeAgainIntent, setPracticeAgainIntent } from '@/services/progress/practiceAgainIntent';

/** A link that gets no answer ends here with a message, so the button never stays on "Starting…". */
export const LINK_WAIT_MS = 10_000;
/** How long a press lets the previous repeat finish resolving: linking this one replaces that handoff. */
export const EARLIER_REPEAT_WAIT_MS = 5_000;

export const REPEAT_NOT_LINKED = 'We couldn’t link this to your last take, so we didn’t start recording. Please try again.';

type Press = { id: number; start: () => void; stage: 'waiting' | 'linking'; refreshed: boolean };

/** This tab already linked a repeat of `sessionId` and no take has used it yet (the start after it failed, or was discarded). */
function linkedAndUnused(userId: string | null, sessionId: string): boolean {
    const open = userId ? getOpenAttemptForUser(userId) : null;
    return !!open && open.sourceSessionId === sessionId && open.resolutionSessionId === undefined
        && getPracticeAgainIntent(open.userId)?.attemptId === open.attemptId;
}

/** This tab's repeat of an EARLIER take is still being resolved. */
function earlierRepeatResolving(userId: string | null, sessionId: string): boolean {
    const open = userId ? getOpenAttemptForUser(userId) : null;
    return !!open && open.sourceSessionId !== sessionId && getPracticeAgainIntent(open.userId)?.attemptId === open.attemptId;
}

/**
 * "Retry this set" and "Practice again?" on the review shown right after recording. They run the same linked repeat as the
 * saved review, then start the take on this page, so "What changed" shows for either way of repeating.
 *
 * `sessionId` is the saved take under review, or '' while there is none to link to (the take then starts plainly).
 *   linked: link first, then start. No comparison is ever promised for a take that isn't linked.
 *   direct (this take can't be compared): start plainly; nothing is compared.
 *   no answer, or a failed link: stay on the review and say so. The next press tries again.
 * A link that answers after its press ended belongs to no take: only another press of a repeat button can use it.
 * Leaving the page ends the repeat: a later take is not one unless the person presses a repeat button again.
 */
export function useInPageRepeat(sessionId: string) {
    const { query, linkState, accept, userId } = useLinkedRepeat(sessionId, { report: false });
    const [press, setPress] = useState<Press | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [earlierWaitOver, setEarlierWaitOver] = useState(false);
    const pressRef = useRef<Press | null>(null);
    const nextId = useRef(0);
    const lateLink = useRef<{ attemptId: string; userId: string } | null>(null);
    const handoff = useSyncExternalStore(subscribeOpenAttempt, openAttemptSnapshot, () => null);

    const end = useCallback((id: number, outcome: 'start' | 'failed') => {
        const current = pressRef.current;
        if (current?.id !== id) return; // another take, another account, or this press already ended
        pressRef.current = null;
        setPress(null);
        if (outcome === 'failed') setError(REPEAT_NOT_LINKED);
        else current.start();
    }, []);

    const repeat = useCallback((start: () => void) => {
        if (pressRef.current) return;
        setError(null);
        if (!sessionId || !userId) { start(); return; }
        setEarlierWaitOver(false);
        const late = lateLink.current;
        const open = getOpenAttemptForUser(userId);
        if (late && open?.attemptId === late.attemptId && open.sourceSessionId === sessionId && open.resolutionSessionId === undefined) setPracticeAgainIntent(late);
        lateLink.current = null;
        pressRef.current = { id: ++nextId.current, start, stage: 'waiting', refreshed: false };
        setPress(pressRef.current);
    }, [sessionId, userId]);

    // A press belongs to the take it was made on.
    useEffect(() => {
        setError(null);
        return () => { pressRef.current = null; setPress(null); };
    }, [sessionId, userId]);

    // The server already knows a repeat that was recorded; only an unused link is lost here, and the next press makes it again.
    const linkedHere = useRef<{ attemptId: string; userId: string } | null>(null);
    const dropUnusedLink = useCallback(() => {
        const link = linkedHere.current;
        if (link && getPracticeAgainIntent(link.userId)?.attemptId === link.attemptId) clearPracticeAgainIntent();
    }, []);
    useEffect(() => {
        window.addEventListener('pagehide', dropUnusedLink);
        return () => { window.removeEventListener('pagehide', dropUnusedLink); dropUnusedLink(); };
    }, [dropUnusedLink]);

    const pressId = press?.id ?? null;
    useEffect(() => {
        if (pressId === null) return undefined;
        const earlier = setTimeout(() => setEarlierWaitOver(true), EARLIER_REPEAT_WAIT_MS);
        const limit = setTimeout(() => end(pressId, 'failed'), LINK_WAIT_MS + EARLIER_REPEAT_WAIT_MS);
        return () => { clearTimeout(earlier); clearTimeout(limit); };
    }, [pressId, end]);

    const { isFetching, refetch } = query;
    useEffect(() => {
        const current = pressRef.current;
        if (!press || current !== press || press.stage !== 'waiting') return;
        if (linkedAndUnused(userId, sessionId)) { end(press.id, 'start'); return; }
        if (!earlierWaitOver && earlierRepeatResolving(userId, sessionId)) return;
        if (isFetching) return;
        const advance = (next: Partial<Press>) => { pressRef.current = { ...press, ...next }; setPress(pressRef.current); };
        if (linkState === 'linked') {
            advance({ stage: 'linking' });
            void accept(() => {
                const open = userId ? getOpenAttemptForUser(userId) : null;
                if (open) linkedHere.current = { attemptId: open.attemptId, userId: open.userId };
                if (pressRef.current?.id !== press.id) { lateLink.current = linkedHere.current; dropUnusedLink(); }
                end(press.id, 'start');
            }).then(() => end(press.id, 'failed'));
        } else if (!press.refreshed) {
            // Read before the evaluation was written, or failed: ask once more before deciding anything.
            advance({ refreshed: true });
            void refetch();
        } else {
            end(press.id, linkState === 'direct' ? 'start' : 'failed');
        }
    }, [press, linkState, isFetching, refetch, accept, userId, sessionId, earlierWaitOver, handoff, end, dropUnusedLink]);

    return { repeat, linking: press !== null, error };
}
