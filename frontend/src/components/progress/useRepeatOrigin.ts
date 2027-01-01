import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { loadRepeatOrigin, type RepeatOriginView } from '@/services/progress/loadRepeatOrigin';
import { MAX_READS, REREAD_MS } from '@/services/progress/settledRead';
import { openAttemptSnapshot, subscribeOpenAttempt } from '@/services/progress/openAttempt';

/** A resolved repeat whose two takes could not be paired yet: an evaluation still being written looks the same as one that never will be. */
const unpaired = (view: RepeatOriginView | undefined): boolean =>
    view?.status === 'repeat' && view.lifecycle === 'completed' && !view.comparisons;

/** Which earlier session this one repeats, read for its owner only. One read, shared by the saved session page and the after-recording screen.
 * `justRecorded`: an unpaired repeat is read again a few times before it is called not comparable. */
export function useRepeatOrigin(sessionId: string, userId: string | null, { justRecorded = false }: { justRecorded?: boolean } = {}) {
    const client = useQueryClient();
    const queryKey = ['repeatOrigin', sessionId, userId];
    const query = useQuery({
        queryKey,
        queryFn: async () => {
            const next = await loadRepeatOrigin(sessionId, userId as string);
            const shown = client.getQueryData<RepeatOriginView>(queryKey);
            // A failed re-read does not take away a link already on screen.
            return next.status === 'error' && shown?.status === 'repeat' ? shown : next;
        },
        enabled: !!sessionId && !!userId,
        // An unpaired answer is never reused by the next page: the missing evaluation may have landed since.
        staleTime: ({ state }) => (unpaired(state.data) ? 0 : 60 * 1000),
        refetchInterval: ({ state }) => (justRecorded && unpaired(state.data) && state.dataUpdateCount < MAX_READS ? REREAD_MS : false),
    });
    // Read with `dataUpdatedAt`, which changes on every read, so the last unchanged answer also ends the wait.
    const pairing = justRecorded && query.dataUpdatedAt > 0 && unpaired(query.data)
        && (client.getQueryState(queryKey)?.dataUpdateCount ?? MAX_READS) < MAX_READS;
    // The attempt that makes this session a repeat is resolved after save without blocking it (`resolveOpenAttemptWith`),
    // so a page opened first can read `none` while it is still pending. Resolving clears the open-attempt handoff, which
    // notifies here (this tab, or another tab through the storage event): read again whenever the handoff changes and
    // this page does not already show a repeat, so the block appears without a reload. A read already in flight may have
    // seen the attempt still pending, and `refetch()` would only join it (no data is cached yet), so the fresh read is
    // queued until that read settles.
    const handoff = useSyncExternalStore(subscribeOpenAttempt, openAttemptSnapshot, () => null);
    const lastHandoff = useRef(handoff);
    const queuedRead = useRef(false);
    const { refetch, isFetching } = query;
    const showsRepeat = query.data?.status === 'repeat';
    useEffect(() => {
        if (lastHandoff.current === handoff) return;
        lastHandoff.current = handoff;
        if (!userId || showsRepeat) return;
        if (isFetching) queuedRead.current = true;
        else void refetch();
    }, [handoff, userId, showsRepeat, isFetching, refetch]);
    useEffect(() => {
        if (isFetching || !queuedRead.current) return;
        queuedRead.current = false;
        if (userId && !showsRepeat) void refetch();
    }, [isFetching, userId, showsRepeat, refetch]);
    return { ...query, pairing };
}
