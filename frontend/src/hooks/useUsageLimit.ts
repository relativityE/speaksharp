import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryFunction } from '@tanstack/react-query';
import { accessRefusalFor, clearAccessRefusalOnFreshAllow, subscribeAccessRefusal } from '@/services/accessRefusal';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { useAuthProvider } from '@/contexts/AuthProvider';

/**
 * Response from check-usage-limit Edge Function
 */
export interface UsageLimitCheck {
    can_start: boolean;
    subscription_status: string;
    is_pro: boolean;
    streak_count: number;
    trial_active?: boolean;
    trial_started_at?: string | null;
    trial_expires_at?: string | null;
    trial_seconds_remaining?: number;
    error?: string;
}

/**
 * Hook to check server-authoritative recording access before starting a session.
 * This enables pre-session validation to prevent frustrating UX
 * where users record for minutes only to find they can't save.
 * 
 * Calls the check-usage-limit Edge Function.
 * 
 * @returns Query result with usage limit information
 */
/**
 * Default fetcher for usage limit check (Phase 3 - Step 1 Alignment)
 */
const defaultFetchUsageLimit = async (session?: { access_token: string }): Promise<UsageLimitCheck> => {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Supabase client not available');

    const { data, error } = await supabase.functions.invoke('check-usage-limit', {
        headers: { Authorization: `Bearer ${session?.access_token}` }
    });

    if (error) throw new Error(error.message);
    return data as UsageLimitCheck;
};

/**
 * Hook to check recording access through the legacy-named endpoint.
 * Follows exact Phase 3 - Step 1 prescription.
 */
function usageLimitQueryFn(
    session: unknown,
    ownerId: string | undefined,
    fetchUsageLimit?: () => Promise<UsageLimitCheck>,
): QueryFunction<UsageLimitCheck> {
    return async ({ signal }) => {
        const refusalAtRequestStart = accessRefusalFor(ownerId);
        const e2eDeps = (typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>).__E2E_DEPS__ : null) as { fetchUsageLimit?: () => Promise<UsageLimitCheck> } | null;
        const fetcher = fetchUsageLimit || e2eDeps?.fetchUsageLimit || (() => defaultFetchUsageLimit(session as { access_token: string }));
        const answer = await fetcher();
        // React Query timestamps receipt, not request start. A canceled or pre-refusal response is not a fresh permit.
        if (!signal.aborted) clearAccessRefusalOnFreshAllow(ownerId, answer, refusalAtRequestStart);
        return answer;
    };
}

export function useUsageLimit(deps?: { fetchUsageLimit?: () => Promise<UsageLimitCheck> }) {
    const { user, session } = useAuthProvider();

    // Prescribed Path: const fetcher = deps?.fetchUsageLimit ?? defaultFetchUsageLimit
    // Note: We wrap in useQuery for UI-side state management (loading/error).
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ['usageLimit', user?.id],
        queryFn: usageLimitQueryFn(session, user?.id, deps?.fetchUsageLimit),
        enabled: !!user && !!session,
        staleTime: 0,
        refetchOnWindowFocus: true,
    });

    // J1.e/J9: when the server refuses this account's recording access mid-page, ask for a fresh answer at once, so
    // the trial-ended screen and the Start gate stop reading a stale "allowed".
    const userId = user?.id;
    useEffect(() => subscribeAccessRefusal((refusal) => {
        if (!userId || refusal.ownerId !== userId) return;
        const filters = { queryKey: ['usageLimit', userId], exact: true };
        // Invalidation alone can join an initial in-flight request. Cancel first, then coalesce observers' refreshes.
        void queryClient.cancelQueries(filters).then(() => queryClient.invalidateQueries(filters, { cancelRefetch: false }));
    }), [queryClient, userId]);

    return query;
}

/**
 * Cache-only read of the same entitlement answer: disabled, so it never starts a fetch of its own and only
 * reflects what useUsageLimit last stored for this user. It carries the real fetcher (not skipToken) because
 * observers of one key share options, and a key-wide invalidation must still be able to run the query.
 */
export function useCachedUsageLimit() {
    const { user, session } = useAuthProvider();
    return useQuery({
        queryKey: ['usageLimit', user?.id],
        queryFn: usageLimitQueryFn(session, user?.id),
        enabled: false,
    });
}
