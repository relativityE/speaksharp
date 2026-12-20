import { useEffect, useRef, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuthProvider } from "../contexts/AuthProvider";
import { sessionService } from "@/services/domainServices";
import { confirmedSaveFor, subscribeToConfirmedSave } from "@/services/loginSessionLog";

const noConfirmedSave = () => null;

/**
 * #1042 PR4: the most-recent REVIEWABLE session for the Practice Home continuity card.
 *
 * Deliberately narrow: it calls sessionService.getRecentReviewable, which selects only id/created_at/
 * duration/status for a single newest row — never transcript, scores, WPM, engine data, or full history.
 *
 * The query key is user-specific, so a late response for user A can never render after switching to user B
 * (React Query keys the cache entry by id; A's in-flight result resolves into A's entry, not B's). The
 * "session just persisted" freshness behavior mirrors usePracticeHistory so returning from a completed
 * recording immediately reflects the new session.
 */
export const useRecentPracticeSummary = () => {
  const { user } = useAuthProvider();
  const confirmedSave = useSyncExternalStore(subscribeToConfirmedSave, () => confirmedSaveFor(user?.id), noConfirmedSave);

  const query = useQuery({
    queryKey: ["recentPracticeSummary", user?.id],
    queryFn: () => sessionService.getRecentReviewable(user!.id),
    enabled: !!user,
    // The saved review can add coaching after Home first read this take. Refresh on
    // return without hiding the cached row when it already names the confirmed take.
    refetchOnMount: confirmedSave ? 'always' : undefined,
    staleTime: ({ state }) => confirmedSave && state.data?.[0]?.id !== confirmedSave.sessionId
      && state.dataUpdatedAt <= confirmedSave.savedAt ? 0 : 5 * 60 * 1000,
  });
  const awaitingSavedTake = !!confirmedSave && query.data?.[0]?.id !== confirmedSave.sessionId
    && query.dataUpdatedAt <= confirmedSave.savedAt && query.errorUpdatedAt <= confirmedSave.savedAt;
  const { refetch } = query;
  const lastSave = useRef(confirmedSave);
  useEffect(() => {
    // The query's staleness rule handles mount. A save observed while already mounted
    // must also refresh; when we have cached data, supersede any pre-save refetch.
    const changed = lastSave.current !== confirmedSave;
    lastSave.current = confirmedSave;
    if (changed && awaitingSavedTake) void refetch();
  }, [awaitingSavedTake, confirmedSave, refetch]);

  // A cached row read before this save is not the latest take. After a fresh read settles,
  // show its own result or error rather than treating a previous row as the take that saved.
  const readBeforeSave = awaitingSavedTake && query.data !== undefined && !query.isError;
  if (!readBeforeSave) return query;
  return {
    ...query, data: undefined, error: null, status: 'pending', isPending: true, isLoading: true, isSuccess: false, isError: false,
    isRefetchError: false, isLoadingError: false, isPlaceholderData: false,
  } as unknown as typeof query;
};
