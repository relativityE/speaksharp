/**
 * Who shows the meaning model's download outside the open points form. PO 2026-12-24: "progress bar shows user download status
 * till 100%", so exactly one bar is on screen from the form's save until the model is ready.
 *
 * On the way to the session page, the app shell carries it (`MeaningDownloadHandover`) for the points just saved. Only a form's
 * own successful save starts that, and it names that save's brief: a cancelled form starts nothing, whatever points were active
 * before. It ends when the card is up, other points or Open Mic are chosen, or the person goes anywhere else.
 *
 * On the session page the card shows it, but only while that part of the card is really in view: on a short window or a phone it
 * sits below the fold (local walk, 2026-12-25), and there the shell keeps showing it.
 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

let carriedBriefId: string | null = null;
let cardOutOfView = false;
let formsOpen = 0;
const listeners = new Set<() => void>();
const changed = (): void => { [...listeners].forEach((listener) => listener()); };
const carry = (briefId: string | null): void => {
    if (carriedBriefId === briefId) return;
    carriedBriefId = briefId;
    changed();
};
const placeCard = (outOfView: boolean): void => {
    if (cardOutOfView === outOfView) return;
    cardOutOfView = outOfView;
    changed();
};

export const carriedMeaningBrief = (): string | null => carriedBriefId;
/** The session page's card is mounted, and the place where it would show its bar is not on screen. */
export const isMeaningCardOutOfView = (): boolean => cardOutOfView;
export const isMeaningFormOpen = (): boolean => formsOpen > 0;
export function subscribeToMeaningHandover(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The form saved these points and the app is opening the session page for them. */
export const startMeaningHandover = (briefId: string): void => carry(briefId);
export const endMeaningHandover = (): void => carry(null);

/** An open points form shows the download itself, so nothing else does. */
export function useMeaningFormOpen(open: boolean): void {
    useLayoutEffect(() => {
        if (!open) return undefined;
        formsOpen += 1; changed();
        return () => { formsOpen -= 1; changed(); };
    }, [open]);
}

/** Room kept clear of the fixed header above, and below for the bar, its words and the phone's fixed bottom bar. */
const HEADER_PX = 72;
const FOOT_PX = 120;

/**
 * For the session page's card: put `place` where its bar goes, and draw the bar only while `showsBar`. Its place is measured
 * before the first paint, so there is no moment without a bar, and then followed as the page scrolls or changes size.
 */
export function useMeaningCardPlace(): { place: RefObject<HTMLDivElement>; showsBar: boolean } {
    const place = useRef<HTMLDivElement>(null);
    const [inView, setInView] = useState(true);
    const formOpen = useSyncExternalStore(subscribeToMeaningHandover, isMeaningFormOpen, isMeaningFormOpen);
    useLayoutEffect(() => {
        if (typeof IntersectionObserver === 'undefined' || !place.current) return undefined;
        if (place.current.getBoundingClientRect().top > window.innerHeight - FOOT_PX) setInView(false);
        const observer = new IntersectionObserver((entries) => { setInView(entries[entries.length - 1].isIntersecting); }, { rootMargin: `-${HEADER_PX}px 0px -${FOOT_PX}px 0px` });
        observer.observe(place.current);
        return () => { observer.disconnect(); };
    }, []);
    useLayoutEffect(() => {
        placeCard(!inView);
        endMeaningHandover();
        return () => { placeCard(false); };
    }, [inView]);
    return { place, showsBar: inView && !formOpen };
}
