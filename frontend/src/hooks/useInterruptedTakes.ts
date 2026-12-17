import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthProvider } from '../contexts/AuthProvider';
import { getInterruptedTakes, type InterruptedTake } from '../lib/storage';
import { useClosedTabSettlement } from './useClosedTabSettlement';

const NONE: InterruptedTake[] = [];

export interface InterruptedTakesRead {
    /** The takes to list. Empty while the newest read failed: an older list may be out of date. */
    takes: InterruptedTake[];
    /** The newest read failed, after the app's own retries. History says so; never an empty list that reads as "none". */
    failed: boolean;
    /** A read is in flight: the first one, a Retry, or a refresh after a recovery. */
    checking: boolean;
    retry: () => void;
}

/**
 * J5.c (PO, Dec 7 22:59Z): the two newest takes recovered, as interrupted, after their tab closed mid-recording. History
 * shows them labelled; Progress, comparisons and coaching never read them.
 */
export const useInterruptedTakes = (recover = true): InterruptedTakesRead => {
    const { user } = useAuthProvider();
    const queryClient = useQueryClient();
    useClosedTabSettlement(recover ? user?.id ?? null : null, (owner) => {
        const scope = { queryKey: ['interruptedTakes', owner], exact: true };
        // An invalidation alone can reuse an unfinished initial fetch. That read may have
        // snapshotted the list before settlement, so discard it before fetching again.
        void queryClient.cancelQueries(scope).then(() => queryClient.invalidateQueries(scope));
    });
    const { data = NONE, isFetching, refetch, errorUpdateCount, errorUpdatedAt, dataUpdatedAt } = useQuery({
        queryKey: ['interruptedTakes', user?.id],
        queryFn: () => getInterruptedTakes(user!.id),
        enabled: !!user,
        // J5.c (Sam, Dec 13): read fresh on every entry to History, never from an earlier visit. This list changes on the
        // server without any settle here: the next take's lease takeover recovers a left take, and an exact save (a late
        // Retry Save) clears one. A cached list then missed the left take, or kept a saved take labelled Interrupted
        // beside its saved row. Dropping the entry when History closes means the list is never older than this visit.
        gcTime: 0,
    });
    // The newest finished read failed. Not `isError`: a Retry with no list yet resets the query to pending, which would
    // hide the failure while it checks and read as "no interrupted takes". It stays failed until a read succeeds.
    const failed = errorUpdateCount > 0 && errorUpdatedAt >= dataUpdatedAt;
    return { takes: failed ? NONE : data, failed, checking: isFetching, retry: () => { void refetch(); } };
};
