/**
 * Prepare the meaning model for Focus Points, loading its code on demand. Cache first, else one download; any number of
 * callers share one load. After a failure only the person's Try again starts another. Never throws.
 */
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import { focusStartBlock, meaningStatus, noteMeaningModuleUnavailable, subscribeToMeaningStatus } from './meaningReadiness';

export async function prepareFocusMeaning(): Promise<void> {
    if (!isFocusMeaningMatcherEnabled()) return;
    let loaded;
    try {
        loaded = await Promise.all([import('./MeaningMatcher'), import('./setUpMeaningDetection')]);
    } catch {
        noteMeaningModuleUnavailable(true);
        return;
    }
    const [{ getMeaningMatcher }, { setUpMeaningDetection }] = loaded;
    const matcher = getMeaningMatcher();
    noteMeaningModuleUnavailable(false);
    await setUpMeaningDetection(matcher);
}

/**
 * The one press on a device that has neither model (`Download & start recording`): the speech model downloads while the
 * meaning model does, and the caller goes on to record only on `ready`. Ends at the first failure, or as soon as the person
 * picks another set of points or Open Mic, so a take never starts as something they did not press Start for.
 */
export async function prepareFocusTake(input: {
    /** Downloads the speech model; resolves true only when it can record. */
    prepareSpeech: () => Promise<boolean>;
    /** Calls back when the press no longer stands. Returns its unsubscribe. */
    onChoiceChanged: (changed: () => void) => () => void;
}): Promise<'ready' | 'failed' | 'changed'> {
    let stopWatching = () => {};
    const changed = new Promise<'changed'>((resolve) => { stopWatching = input.onChoiceChanged(() => resolve('changed')); });
    let stopListening = () => {};
    const meaning = new Promise<boolean>((resolve) => {
        const read = () => {
            const block = focusStartBlock(true);
            if (block !== 'preparing') resolve(block === null);
        };
        stopListening = subscribeToMeaningStatus(read);
        read();
    });
    if (meaningStatus()?.kind !== 'failed') void prepareFocusMeaning();
    const speech = input.prepareSpeech().catch(() => false);
    const failure = (part: Promise<boolean>) => part.then((ok) => (ok ? new Promise<never>(() => {}) : 'failed' as const));
    try {
        return await Promise.race([
            changed,
            failure(speech),
            failure(meaning),
            Promise.all([speech, meaning]).then(([a, b]) => (a && b ? 'ready' as const : 'failed' as const)),
        ]);
    } finally {
        stopWatching();
        stopListening();
    }
}
