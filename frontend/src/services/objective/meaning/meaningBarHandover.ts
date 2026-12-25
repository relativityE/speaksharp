/**
 * Who shows the meaning model's download between the points form, which starts it, and the session page's card. That page has to
 * load first, and until then nothing showed it. PO 2026-12-24: "progress bar shows user download status till 100%". So the app
 * shell carries the bar (`MeaningDownloadHandover`) for the points just saved, from that save until the card is on screen.
 *
 * Only a form's own successful save starts it, and it names that save's brief: a cancelled form starts nothing, whatever points
 * were active before. It ends when the card shows, other points or Open Mic are chosen, or the person goes anywhere else.
 */
import { useLayoutEffect } from 'react';

let carriedBriefId: string | null = null;
const listeners = new Set<() => void>();
const carry = (briefId: string | null): void => {
    if (carriedBriefId === briefId) return;
    carriedBriefId = briefId;
    [...listeners].forEach((listener) => listener());
};

export const carriedMeaningBrief = (): string | null => carriedBriefId;
export function subscribeToMeaningHandover(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The form saved these points and the app is opening the session page for them. */
export const startMeaningHandover = (briefId: string): void => carry(briefId);
export const endMeaningHandover = (): void => carry(null);

/** The session page's card is on screen and shows the download itself. */
export function useMeaningCardShown(): void {
    useLayoutEffect(() => { endMeaningHandover(); }, []);
}
