/**
 * The meaning model's download, outside the session page: in the open points form, and in the app shell on the way from the form
 * to the session page (`meaningBarHandover.ts`). Same words, bar and test id as the card in FocusMeaningOptIn.tsx, whose code
 * arrives only with that page. It lies over its container's top edge, takes no clicks and moves nothing.
 */
import React, { useLayoutEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import type { MeaningMatcherStatus } from '@/services/objective/meaning/MeaningMatcher';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import { carriedMeaningBrief, endMeaningHandover, subscribeToMeaningHandover } from '@/services/objective/meaning/meaningBarHandover';
import { meaningProgressCopy, meaningStatus, subscribeToMeaningStatus } from '@/services/objective/meaning/meaningReadiness';
import { useSessionStore } from '@/stores/useSessionStore';

export const MeaningDownloadBar: React.FC<{ status: MeaningMatcherStatus | null; className: string }> = ({ status, className }) => (
    status?.kind !== 'downloading' ? null : (
        <div role="status" data-testid="focus-meaning-progress" className={`pointer-events-none inset-x-0 top-0 overflow-hidden bg-card ${className}`}>
            <div
                role="progressbar"
                aria-label="Meaning-based detection download"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={status.pct}
                className="h-1 w-full bg-neutral-border-soft"
            >
                <div className="h-full bg-focus-points" style={{ width: `${status.pct}%` }} />
            </div>
            <p className="truncate pl-6 pr-12 pt-0.5 text-[12px] font-semibold leading-4 text-neutral-body sm:pl-8">{meaningProgressCopy(status)}</p>
        </div>
    )
);

/** In the app shell: the download for the points just saved, on the way to the session page. */
export const MeaningDownloadHandover: React.FC = () => {
    const status = useSyncExternalStore(subscribeToMeaningStatus, meaningStatus, meaningStatus);
    const carried = useSyncExternalStore(subscribeToMeaningHandover, carriedMeaningBrief, carriedMeaningBrief);
    const activeBriefId = useSessionStore((state) => state.activeObjectiveBrief?.briefId ?? null);
    const { pathname } = useLocation();
    useLayoutEffect(() => { if (pathname !== '/session') endMeaningHandover(); }, [pathname]);
    useLayoutEffect(() => { if (carriedMeaningBrief() !== activeBriefId) endMeaningHandover(); }, [activeBriefId]);
    if (carried === null || carried !== activeBriefId || !isFocusMeaningMatcherEnabled()) return null;
    return <MeaningDownloadBar status={status} className="fixed z-[60] pb-1 shadow" />;
};
