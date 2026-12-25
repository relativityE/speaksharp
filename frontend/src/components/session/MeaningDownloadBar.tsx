/**
 * The meaning model's download, outside the session page: in the open points form, and in the app shell on the way from the form
 * to the session page, and there while the card is off screen (`meaningBarHandover.ts`). Same words, bar and test id as the card
 * in FocusMeaningOptIn.tsx, whose code arrives only with that page. It takes no clicks and moves nothing:
 * over the form's top edge, or just below the fixed page header, never over it.
 */
import React, { useLayoutEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import type { MeaningMatcherStatus } from '@/services/objective/meaning/MeaningMatcher';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import { carriedMeaningBrief, endMeaningHandover, isMeaningCardOutOfView, isMeaningFormOpen, subscribeToMeaningHandover } from '@/services/objective/meaning/meaningBarHandover';
import { meaningProgressCopy, meaningStatus, subscribeToMeaningStatus } from '@/services/objective/meaning/meaningReadiness';
import { useSessionStore } from '@/stores/useSessionStore';

export const MeaningDownloadBar: React.FC<{ status: MeaningMatcherStatus | null; className: string }> = ({ status, className }) => (
    status?.kind !== 'downloading' ? null : (
        <div role="status" data-testid="focus-meaning-progress" className={`pointer-events-none inset-x-0 overflow-hidden bg-card ${className}`}>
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

/** In the app shell: the download for the points just saved, on the way to the session page and while its card is off screen. */
export const MeaningDownloadHandover: React.FC = () => {
    const status = useSyncExternalStore(subscribeToMeaningStatus, meaningStatus, meaningStatus);
    const carried = useSyncExternalStore(subscribeToMeaningHandover, carriedMeaningBrief, carriedMeaningBrief);
    const cardOutOfView = useSyncExternalStore(subscribeToMeaningHandover, isMeaningCardOutOfView, isMeaningCardOutOfView);
    const formOpen = useSyncExternalStore(subscribeToMeaningHandover, isMeaningFormOpen, isMeaningFormOpen);
    const activeBriefId = useSessionStore((state) => state.activeObjectiveBrief?.briefId ?? null);
    const { pathname } = useLocation();
    useLayoutEffect(() => { if (pathname !== '/session') endMeaningHandover(); }, [pathname]);
    useLayoutEffect(() => { if (carriedMeaningBrief() !== activeBriefId) endMeaningHandover(); }, [activeBriefId]);
    const onTheWay = carried !== null && carried === activeBriefId;
    if (formOpen || !(onTheWay || cardOutOfView) || !isFocusMeaningMatcherEnabled()) return null;
    return <MeaningDownloadBar status={status} className="fixed top-[calc(var(--header-height)+1px)] z-30 pb-1 shadow" />;
};
