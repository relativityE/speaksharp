/**
 * #10 (PO 2026-12-23): opening Focus Points loads the meaning model, whichever way it was opened.
 *
 * Set-up used to start only when the "Meaning-based detection" panel mounted, and that panel exists only on the screen
 * before a take. The points form never started it, and a take begun from a review (Retry, or a new set) could run start to
 * finish with nothing loaded and nothing said. The page now asks for it as soon as Focus Points is open.
 *
 * Returns the model's status for the page's status bar, or null when Focus Points is closed or the feature is off. The
 * matcher is loaded lazily, so a flag-off build never requests it. Set-up is cache-first, idempotent, and after a failure
 * waits for the user's Try again, so any number of callers start at most one load.
 *
 * PO 2026-12-24: Start waits for this model, so while Focus Points is open a model that was given up (a check that ran out
 * of time, a cache the browser cleared) is prepared again instead of leaving Start waiting for a load nobody began.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { MeaningMatcherStatus } from '@/services/objective/meaning/MeaningMatcher';
import { fetchMeaningFiles } from '@/services/objective/meaning/meaningFilesFetch';
import { meaningProgressCopy, meaningStatus, subscribeToMeaningStatus } from '@/services/objective/meaning/meaningReadiness';
import { prepareFocusMeaning } from '@/services/objective/meaning/prepareFocusMeaning';
import type { SttStatus } from '@/types/transcription';

export function useFocusMeaningSetup(open: boolean): MeaningMatcherStatus | null {
    const active = open && isFocusMeaningMatcherEnabled();
    const status = useSyncExternalStore(subscribeToMeaningStatus, meaningStatus, meaningStatus);
    const notStarted = status === null || status.kind === 'absent' || status.kind === 'consented';
    useEffect(() => { if (active && notStarted) void prepareFocusMeaning(); }, [active, notStarted]);
    return active ? status : null;
}

/**
 * PO 2026-12-24: the meaning model downloads when the speech model does, so that going from Open Mic to Focus Points downloads
 * nothing. Once Open Mic can record, fetch the missing files into the cache. Nothing here waits, shows or holds anything.
 *
 * Imported with the page, never on demand: this runs while a take may be live, and a code file that fails to load then makes the
 * app-wide stale-build recovery reload the page (staleChunkRecovery.ts), which a `.catch` here cannot stop.
 */
export function useMeaningFilesForLater(openMicReady: boolean): void {
    const wanted = openMicReady && isFocusMeaningMatcherEnabled();
    useEffect(() => {
        if (wanted) fetchMeaningFiles();
    }, [wanted]);
}

export const MEANING_FAILED_BAR_COPY = 'Meaning-based detection couldn’t be loaded. Press Try again to start Focus Points.';

/** PO 2026-12-24: when there is no room to keep the download, say so and that the next visit downloads it again. */
export const MEANING_NOT_KEPT_BAR_COPY = 'Focus Points is ready. Your browser is out of storage space, so it will need to download again next time.';

/** What the status bar says about the model, or null when there is nothing to say (ready and kept, or not asked for). */
export function focusMeaningBarStatus(status: MeaningMatcherStatus | null): SttStatus | null {
    if (status?.kind === 'downloading') {
        return { type: 'downloading', message: meaningProgressCopy(status) } as SttStatus;
    }
    if (status?.kind === 'ready' && status.notKept) return { type: 'warning', message: MEANING_NOT_KEPT_BAR_COPY } as SttStatus;
    if (status?.kind === 'failed') return { type: 'warning', message: MEANING_FAILED_BAR_COPY } as SttStatus;
    return null;
}
