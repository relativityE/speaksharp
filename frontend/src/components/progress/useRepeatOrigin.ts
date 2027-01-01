import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { loadRepeatOrigin } from '@/services/progress/loadRepeatOrigin';
import { openAttemptSnapshot, subscribeOpenAttempt } from '@/services/progress/openAttempt';

/** Which earlier session this one repeats, read for its owner only. One read, shared by the saved session page and the after-recording screen. */
export function useRepeatOrigin(sessionId: string, userId: string | null) {
    const query = useQuery({
        queryKey: ['repeatOrigin', sessionId, userId],
        queryFn: () => loadRepeatOrigin(sessionId, userId as string),
        enabled: !!sessionId && !!userId,
        staleTime: 60 * 1000,
    });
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
    return query;
}
