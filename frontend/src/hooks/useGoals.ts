import { useCallback } from 'react';
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAuthProvider } from '@/contexts/AuthProvider';
import { safeLocalStorageSet, safeLocalStorageRemove, safeLocalStorageGetJSON } from '@/lib/safeStorage';
import { goalsService } from '@/services/domainServices';
import logger from '../lib/logger';
import { GOALS_STORAGE_KEY, DEFAULT_GOALS } from '@/config/env';
import type { UserGoals } from '@/types/goals';

export type GoalSaveResult = { goals: UserGoals; status: 'synced' | 'local-only'; syncError: boolean };
type StoredGoals = { goals: UserGoals; pending: boolean };
const isGoals = (value: unknown): value is UserGoals => {
    if (!value || typeof value !== 'object') return false;
    const goals = value as Partial<UserGoals>;
    return Number.isInteger(goals.weeklyGoal) && Number.isInteger(goals.clarityGoal)
        && Number(goals.weeklyGoal) >= 1 && Number(goals.weeklyGoal) <= 20
        && Number(goals.clarityGoal) >= 50 && Number(goals.clarityGoal) <= 100;
};
const readStoredGoals = (key: string): StoredGoals => {
    const cached = safeLocalStorageGetJSON<unknown>(key, null);
    if (isGoals(cached)) return { goals: cached, pending: false };
    if (cached && typeof cached === 'object') {
        const record = cached as Partial<StoredGoals>;
        if (isGoals(record.goals) && typeof record.pending === 'boolean') return { goals: record.goals, pending: record.pending };
    }
    return { goals: DEFAULT_GOALS, pending: false };
};
const storeGoals = (key: string, goals: UserGoals, pending: boolean) =>
    safeLocalStorageSet(key, JSON.stringify({ goals, pending }));

/**
 * An unsaved goal being saved again, per account key. A newer save waits for it, so the older value can never land last. It gives the
 * account version that retry wrote (undefined when it wrote nothing), which is then the state a newer goal is chosen from.
 */
const recoveries = new Map<string, Promise<string | undefined>>();
/** Accounts whose unsaved goal was already retried in this page load: one automatic try each, never a loop. */
const retried = new WeakMap<QueryClient, Set<string>>();

/**
 * Custom hook for managing user goals with Supabase sync and localStorage fallback.
 * 
 * ARCHITECTURE FIX (Senior Architect): 
 * Refactored to TanStack Query to prevent race conditions between local state 
 * and DB re-fetches during 'Surgical Fix 5'.
 * 
 * - Deterministic: Shares state across all components via Query Cache.
 * - Robust: Implements optimistic updates and explicit invalidation.
 */
export function useGoals() {
    const { user } = useAuthProvider();
    const queryClient = useQueryClient();
    const userId = user?.id;
    // The old shared key has no reliable owner. Never import it into any account.
    const storageKey = userId ? `${GOALS_STORAGE_KEY}:user:${userId}` : `${GOALS_STORAGE_KEY}:anonymous`;
    const stored = readStoredGoals(storageKey);

    // 1. Fetcher with localStorage fallback
    const { data, isLoading } = useQuery({
        queryKey: ['userGoals', userId],
        queryFn: async ({ signal }): Promise<GoalSaveResult> => {
            const local = readStoredGoals(storageKey);
            if (!userId) return { goals: local.goals, status: 'local-only', syncError: false };
            if (local.pending) {
                // An earlier save never reached the account. It is saved again here, but only onto the account state the user chose it
                // from (`version`, carried by the stored goals); a newer account goal is kept and shown instead.
                const unsaved: GoalSaveResult = { goals: local.goals, status: 'local-only', syncError: true };
                const tried = retried.get(queryClient) ?? new Set<string>();
                if (tried.has(storageKey)) return unsaved;
                retried.set(queryClient, tried.add(storageKey));
                const recovery = goalsService.saveUnsaved(userId, local.goals.weeklyGoal, local.goals.version);
                const landed = recovery.then((retry) => retry.written ? retry.goals.version : undefined, () => undefined);
                recoveries.set(storageKey, landed);
                try {
                    const { goals: remote, written } = await recovery;
                    const now = readStoredGoals(storageKey);
                    if (now.pending && now.goals.weeklyGoal === local.goals.weeklyGoal) storeGoals(storageKey, remote, false);
                    // A newer goal is waiting: it stays, on top of the version this retry just wrote.
                    else if (now.pending && written) storeGoals(storageKey, { ...now.goals, version: remote.version }, true);
                    return { goals: remote, status: 'synced', syncError: false };
                } catch (err) {
                    logger.info({ err }, '[useGoals] Unsaved goal still not accepted; keeping local goals');
                    return unsaved;
                } finally {
                    if (recoveries.get(storageKey) === landed) recoveries.delete(storageKey);
                }
            }

            try {
                const remote = await goalsService.get(userId);
                if (remote) {
                    if (!signal.aborted) storeGoals(storageKey, remote, false);
                    return { goals: remote, status: 'synced', syncError: false };
                }
                return { goals: local.goals, status: 'local-only', syncError: false };
            } catch (err) {
                logger.info({ err }, '[useGoals] Account goal read unavailable');
                return { goals: local.goals, status: 'local-only', syncError: true };
            }
        },
        staleTime: 5 * 60 * 1000,
        retry: false,
        placeholderData: undefined,
    });
    const current: GoalSaveResult = data ?? { goals: stored.goals, status: 'local-only', syncError: Boolean(userId && stored.pending) };

    // 2. Mutation for updating goals
    const mutation = useMutation({
        mutationFn: async ({ newGoals, ownerId, key }: { newGoals: Partial<UserGoals>; ownerId: string | undefined; key: string }): Promise<GoalSaveResult> => {
            // PO 2026-12-23: a partial edit (the weekly target) is merged locally but only the edited fields are sent
            // remotely, so an unknown stored legacy value (clarity_goal) is never overwritten by a local default.
            const merged: UserGoals = { ...readStoredGoals(key).goals, ...newGoals };
            storeGoals(key, merged, Boolean(ownerId));

            if (ownerId) {
                merged.version = (await recoveries.get(key)) ?? merged.version;
                try {
                    return { goals: await goalsService.upsert(ownerId, newGoals), status: 'synced', syncError: false };
                } catch (err) {
                    logger.info({ err }, '[useGoals] Remote goal sync failed; keeping local goals');
                    return { goals: merged, status: 'local-only', syncError: true };
                }
            }
            return { goals: merged, status: 'local-only', syncError: false };
        },
        onSuccess: (settled, variables) => {
            const ownerId = variables.ownerId;
            storeGoals(variables.key, settled.goals, settled.syncError);
            queryClient.setQueryData(['userGoals', ownerId], settled);

            if (ownerId) {
                void queryClient.invalidateQueries({ queryKey: ["userProfile", ownerId] });
                void queryClient.invalidateQueries({ queryKey: ["sessionCount", ownerId] });
                void queryClient.invalidateQueries({ queryKey: ["analyticsSummary", ownerId] });
            }
        },
        onError: (err) => {
            logger.error({ err }, '[useGoals] Mutation failed');
        }
    });

    const setGoals = useCallback(async (newGoals: Partial<UserGoals>) => {
        await queryClient.cancelQueries({ queryKey: ['userGoals', userId], exact: true });
        const settled = await mutation.mutateAsync({ newGoals, ownerId: userId, key: storageKey });
        return settled;
    }, [mutation, userId, storageKey, queryClient]);

    const resetGoals = useCallback(async () => {
        await queryClient.cancelQueries({ queryKey: ['userGoals', userId], exact: true });
        safeLocalStorageRemove(storageKey);
        if (userId) {
            await mutation.mutateAsync({ newGoals: DEFAULT_GOALS, ownerId: userId, key: storageKey });
        } else {
            queryClient.setQueryData(['userGoals', undefined], { goals: DEFAULT_GOALS, status: 'local-only', syncError: false });
        }
    }, [userId, storageKey, mutation, queryClient]);

    return {
        ownerId: userId,
        goals: current.goals,
        setGoals,
        resetGoals,
        isLoading,
        syncError: current.syncError,
        defaultGoals: DEFAULT_GOALS,
    };
}

export { DEFAULT_GOALS };
