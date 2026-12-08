import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthProvider } from '../contexts/AuthProvider';
import { getInterruptedTakes, type InterruptedTake } from '../lib/storage';
import { useClosedTabSettlement } from './useClosedTabSettlement';

const NONE: InterruptedTake[] = [];

/**
 * J5.c (PO, Dec 7 22:59Z): the two newest takes recovered, as interrupted, after their tab closed mid-recording. History
 * shows them labelled; Progress, comparisons and coaching never read them.
 */
export const useInterruptedTakes = (recover = true): InterruptedTake[] => {
    const { user } = useAuthProvider();
    const queryClient = useQueryClient();
    useClosedTabSettlement(recover ? user?.id ?? null : null, (owner) => {
        const scope = { queryKey: ['interruptedTakes', owner], exact: true };
        // An invalidation alone can reuse an unfinished initial fetch. That read may have
        // snapshotted the list before settlement, so discard it before fetching again.
        void queryClient.cancelQueries(scope).then(() => queryClient.invalidateQueries(scope));
    });
    const { data = NONE } = useQuery({
        queryKey: ['interruptedTakes', user?.id],
        queryFn: () => getInterruptedTakes(user!.id),
        enabled: !!user,
    });
    return data;
};
