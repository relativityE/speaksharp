/**
 * #10 (PO 2026-12-23): opening Focus Points loads the meaning model, whichever way it was opened.
 *
 * Set-up used to start only when the "Meaning-based detection" panel mounted, and that panel exists only on the screen
 * before a take. The points form never started it, and a take begun from a review (Retry, or a new set) could run start to
 * finish with nothing loaded and nothing said. The page now asks for it as soon as Focus Points is open.
 *
 * Returns the model's status for the page's status bar, or null when Focus Points is closed or the feature is off. The
 * matcher is loaded lazily, so a flag-off build never requests it. `setUpMeaningDetection` is cache-first, idempotent, and
 * after a failure waits for the user's Try again, so any number of callers start at most one load.
 */
import { useEffect, useState } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import type { MeaningMatcherStatus } from '@/services/objective/meaning/MeaningMatcher';
import type { SttStatus } from '@/types/transcription';

export function useFocusMeaningSetup(open: boolean): MeaningMatcherStatus | null {
    const active = open && isFocusMeaningMatcherEnabled();
    const [status, setStatus] = useState<MeaningMatcherStatus | null>(null);
    useEffect(() => {
        if (!active) { setStatus(null); return; }
        let live = true;
        let unsubscribe = () => {};
        void Promise.all([
            import('@/services/objective/meaning/MeaningMatcher'),
            import('@/services/objective/meaning/setUpMeaningDetection'),
        ]).then(([{ getMeaningMatcher }, { setUpMeaningDetection }]) => {
            if (!live) return;
            const matcher = getMeaningMatcher();
            const read = () => { setStatus(matcher.getStatus()); };
            unsubscribe = matcher.subscribe(read);
            void setUpMeaningDetection(matcher);
            read();
        }).catch(() => {
            // The app could not load its own code for this. The points are still checked by keywords, so say so.
            if (live) setStatus({ kind: 'failed', code: 'MEANING_MODULE_UNAVAILABLE' });
        });
        return () => { live = false; unsubscribe(); };
    }, [active]);
    return active ? status : null;
}

export const MEANING_FAILED_BAR_COPY = 'Meaning-based detection couldn’t be loaded. Your points will be checked by keywords.';

/** What the status bar says about the model, or null when there is nothing to say (ready, or not asked for). */
export function focusMeaningBarStatus(status: MeaningMatcherStatus | null): SttStatus | null {
    if (status?.kind === 'downloading') {
        return {
            type: 'downloading',
            message: `${status.fromCache ? 'Loading' : 'Downloading'} meaning-based detection… ${status.pct}%`,
        } as SttStatus;
    }
    if (status?.kind === 'failed') return { type: 'warning', message: MEANING_FAILED_BAR_COPY } as SttStatus;
    return null;
}
