import { useQuery } from "@tanstack/react-query";
import { useAuthProvider } from "../contexts/AuthProvider";
import { sessionService } from "@/services/domainServices";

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
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const sessionJustPersisted = root?.getAttribute('data-session-persisted') === 'true';
  const justPersistedId = sessionJustPersisted ? root?.getAttribute('data-session-persisted-id') ?? null : null;

  const query = useQuery({
    queryKey: ["recentPracticeSummary", user?.id],
    queryFn: () => sessionService.getRecentReviewable(user!.id),
    enabled: !!user,
    staleTime: sessionJustPersisted ? 0 : 5 * 60 * 1000,
    refetchOnMount: sessionJustPersisted ? 'always' : undefined,
  });

  /**
   * PO (Dec 13) — A ROW READ BEFORE THE SAVE IS NOT THE LAST SESSION.
   *
   * The refetch above makes the newest save show up eventually, but React Query keeps serving the cached row while it
   * runs. After a take saves, that cached row is an OLDER take: Home quoted its lesson as "your last session's" and its
   * Review opened the wrong take until the read landed. Worst when the new take's coaching failed (both providers down),
   * because the right answer is no lesson at all. While a read is in flight and the cached first row is not the take
   * that just saved, Home is told the truth instead: it is still checking. A settled read is shown as it is, whatever
   * it holds, and a failed one keeps its own honest state.
   */
  const readBeforeSave = justPersistedId !== null && query.isFetching && query.data !== undefined
    && query.data[0]?.id !== justPersistedId;
  if (!readBeforeSave) return query;
  return {
    ...query, data: undefined, error: null, status: 'pending', isPending: true, isLoading: true, isSuccess: false, isError: false,
    isRefetchError: false, isLoadingError: false, isPlaceholderData: false,
  } as unknown as typeof query;
};
