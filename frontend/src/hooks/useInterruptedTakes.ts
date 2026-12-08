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
        void queryClient.invalidateQueries({ queryKey: ['interruptedTakes', owner], exact: true });
    });
    const { data = NONE } = useQuery({
        queryKey: ['interruptedTakes', user?.id],
        queryFn: () => getInterruptedTakes(user!.id),
        enabled: !!user,
    });
    return data;
};
