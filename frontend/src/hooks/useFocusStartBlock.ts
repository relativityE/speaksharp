import { useSyncExternalStore } from 'react';
import { focusStartBlock, subscribeToMeaningStatus, type FocusStartBlock } from '@/services/objective/meaning/meaningReadiness';

/** Whether the meaning model holds Start for the Focus Points on screen. Reading it loads nothing. */
export function useFocusStartBlock(focusPoints: boolean): FocusStartBlock | null {
    const read = () => focusStartBlock(focusPoints);
    return useSyncExternalStore(subscribeToMeaningStatus, read, read);
}
