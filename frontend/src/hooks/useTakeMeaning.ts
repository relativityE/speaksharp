/**
 * #13/#15/#16 (PO 2026-12-23, item 7) — the meaning result the review of THIS take may use, and the late re-check.
 *
 * Usually the check finished at Stop and is simply read here. When it did not (the model wasn't ready, so only keywords were
 * checked), or it judged other text than the page shows, the same take is checked again once the model is ready, from the
 * words the person can still read on this page and nothing else. Only the take this tab finished qualifies, never a reopened or
 * recovered one. It never loads a model, never brings back words that expired or were not kept, never touches the saved
 * results, and is dropped the moment the take, the person or the page changes.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { isFocusMeaningMatcherEnabled } from '@/config/focusMeaningMatcher';
import { authEpoch } from '@/services/loginSessionLog';
import {
    isWitnessedTake, localMeaningGeneration, localMeaningSnapshot, publishLocalMeaning, selectLocalMeaning, subscribeToLocalMeaning,
    takeWitnessSnapshot,
    type LocalMeaningEvaluation,
} from '@/services/objective/localMeaningEvaluation';
import { splitAtPauses } from '@/services/objective/meaning/spokenPauses';
import type { NliScores } from '@/services/objective/meaning/meaningCoverage';

/** One re-check may take this long; after that the take stays unverified. */
export const RECHECK_LIMIT_MS = 30_000;

export interface TakeMeaning {
    evaluation: LocalMeaningEvaluation | null;
    /** Known for certain: this take's points were decided by keywords. False when that isn't known (a reopened take). */
    keywordsOnly: boolean;
    /** The take will be checked again when the model is ready. */
    recheckPending: boolean;
}

export function useTakeMeaning(input: {
    sessionId: string | null;
    ownerId: string | null;
    /** The take's own point set in order; null until its results are in (or for Open Mic). */
    points: readonly { id: string; label: string }[] | null;
    /** The words the person may read right now; null when there are none to read. */
    transcript: string | null;
    /** What decided the points at Stop, when that was reported for this take. */
    engine: 'keyword' | 'nli' | null;
}): TakeMeaning {
    const { sessionId, ownerId, transcript } = input;
    const stored = useSyncExternalStore(subscribeToLocalMeaning, localMeaningSnapshot, () => null);
    const witness = useSyncExternalStore(subscribeToLocalMeaning, takeWitnessSnapshot, () => null);
    const evaluation = selectLocalMeaning(stored, input);
    const [recheckPending, setRecheckPending] = useState(false);
    const pointsKey = input.points ? JSON.stringify(input.points.map(({ id, label }) => ({ id, label }))) : null;
    const needed = isFocusMeaningMatcherEnabled() && evaluation === null && isWitnessedTake(witness, input) && Boolean(sessionId && ownerId && transcript?.trim())
        && pointsKey !== null && pointsKey !== '[]';

    // This take's own pauses, read before any waiting starts.
    const pauses = witness?.pauses;

    useEffect(() => {
        if (!needed || !sessionId || !ownerId || !transcript || !pointsKey) return;
        const points = JSON.parse(pointsKey) as { id: string; label: string }[];
        const judged = splitAtPauses([{ text: transcript, startSec: 0, pauses }]);
        const epoch = authEpoch();
        const startedAtGeneration = localMeaningGeneration();
        let over = false;
        let busy = false;
        let unsubscribe = () => {};
        let limit: ReturnType<typeof setTimeout> | undefined;
        void import('@/services/objective/meaning/MeaningMatcher').then(({ peekMeaningMatcher }) => {
            const matcher = peekMeaningMatcher();
            if (over || !matcher) return;
            const step = async () => {
                if (over || busy) return;
                if (!matcher.isReady()) { setRecheckPending(matcher.getStatus().kind === 'downloading'); return; }
                busy = true;
                setRecheckPending(true);
                limit = setTimeout(() => { over = true; setRecheckPending(false); }, RECHECK_LIMIT_MS);
                const checked = await matcher.matchLive(
                    points.map((p) => p.label), judged,
                    { known: new Map<string, NliScores>(), cancelled: () => over },
                );
                if (over) return;
                clearTimeout(limit);
                over = true; // One check per text: a result that can't be used is not asked for again.
                setRecheckPending(false);
                if (checked?.length !== points.length) return; // Could not finish: the keyword result stands, unverified.
                publishLocalMeaning({
                    startedAtGeneration, sessionId, ownerId, epoch, judged, engine: 'nli', fallbackReason: undefined,
                    points: points.map((p, i) => ({ ...p, status: checked[i].status })),
                });
            };
            unsubscribe = matcher.subscribe(() => { void step(); });
            void step();
        }).catch(() => { /* The keyword result stands, unverified. */ });
        return () => { over = true; clearTimeout(limit); unsubscribe(); setRecheckPending(false); };
    }, [needed, sessionId, ownerId, transcript, pointsKey, pauses]);

    return { evaluation, keywordsOnly: evaluation === null && input.engine === 'keyword', recheckPending: needed && recheckPending };
}
